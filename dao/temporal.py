from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from dateutil import tz
from dateutil.rrule import rrulestr
from sqlalchemy import select

from .db import Record
from .schemas import ClassMeeting

UTC = timezone.utc


def utc(value):
    if value.tzinfo is None:
        raise ValueError('Timezone-aware timestamp required')
    return value.astimezone(UTC)


def localize(value: datetime, zone: str):
    localized = value.replace(tzinfo=ZoneInfo(zone))
    if not tz.datetime_exists(localized):
        raise ValueError(f'Nonexistent local time: {value}')
    if tz.datetime_ambiguous(localized):
        raise ValueError(f'Ambiguous local time requires explicit offset: {value}')
    return localized


def clock(value):
    value = value.strip().lower().replace(' ', '').replace('.', '')
    if value in ('midnight', '24:00'):
        return time(0)
    if value == 'noon':
        return time(12)
    for fmt in ('%I:%M%p', '%I%p', '%H:%M'):
        try:
            return datetime.strptime(value, fmt).time()
        except ValueError:
            continue
    raise ValueError(f'Unrecognized operating time: {value}')


def day_bounds(day, zone):
    z = ZoneInfo(zone)
    return datetime.combine(day, time.min, z).astimezone(UTC), datetime.combine(day + timedelta(days=1), time.min, z).astimezone(UTC)


def merge(intervals):
    result = []
    for start, end in sorted((utc(a), utc(b)) for a, b in intervals):
        if result and start <= result[-1][1]:
            result[-1] = (result[-1][0], max(end, result[-1][1]))
        else:
            result.append((start, end))
    return result


def subtract(intervals, closures):
    for close_start, close_end in merge(closures):
        output = []
        for start, end in intervals:
            if end <= close_start or start >= close_end:
                output.append((start, end))
            else:
                if start < close_start:
                    output.append((start, close_start))
                if end > close_end:
                    output.append((close_end, end))
        intervals = output
    return intervals


def hours_for_day(session, facility, day, at=None):
    at = at or datetime.now(UTC)
    records = session.scalars(select(Record).where(Record.entity_id == facility.id, Record.kind == 'hours')).all()
    intervals, provenance, found, stale = [], [], False, False
    start_day, end_day = day_bounds(day, facility.timezone)
    for source_day in (day - timedelta(days=1), day):
        candidates = [r for r in records if r.payload['date'] == source_day.isoformat()]
        if not candidates:
            continue
        chosen = min(candidates, key=lambda r: (r.payload.get('authority_rank', 100), -datetime.fromisoformat(r.retrieved_at).timestamp()))
        expired = bool(chosen.expires_at and datetime.fromisoformat(chosen.expires_at) < at)
        if source_day == day:
            found = True
            stale = expired
        if expired:
            continue
        provenance.append({'source_url': chosen.source_url, 'retrieved_at': chosen.retrieved_at, 'verification': chosen.verification, 'scope': chosen.payload.get('scope', 'facility')})
        for opening, closing in chosen.payload['intervals']:
            a, b = utc(datetime.fromisoformat(opening)), utc(datetime.fromisoformat(closing))
            if a < end_day and b > start_day:
                intervals.append((max(a, start_day), min(b, end_day)))
    closures = session.scalars(select(Record).where(Record.entity_id == facility.id, Record.kind == 'closure')).all()
    blocked = [(datetime.fromisoformat(r.payload['start']), datetime.fromisoformat(r.payload['end'])) for r in closures]
    intervals = subtract(merge(intervals), blocked)
    status = 'stale' if stale else 'known' if found else 'unknown'
    return {'status': status, 'date': day.isoformat(), 'timezone': facility.timezone, 'intervals': [{'start': a.isoformat(), 'end': b.isoformat()} for a, b in intervals] if status == 'known' else [], 'provenance': provenance}


def is_open(session, facility, start, end):
    zone = ZoneInfo(facility.timezone)
    day = start.astimezone(zone).date()
    last = (end - timedelta(microseconds=1)).astimezone(zone).date()
    intervals = []
    while day <= last:
        data = hours_for_day(session, facility, day)
        if data['status'] != 'known':
            return 'unknown'
        intervals.extend((datetime.fromisoformat(i['start']), datetime.fromisoformat(i['end'])) for i in data['intervals'])
        day += timedelta(days=1)
    return 'open' if any(a <= utc(start) and utc(end) <= b for a, b in merge(intervals)) else 'closed'


def expand_meeting(payload, day, zone):
    meeting = ClassMeeting.model_validate(payload)
    if meeting.status == 'cancelled':
        return []
    lower, upper = day_bounds(day, zone)
    duration = utc(meeting.end) - utc(meeting.start)
    local_start = meeting.start.astimezone(ZoneInfo(meeting.timezone))
    starts = [local_start]
    if meeting.rrule:
        rule = rrulestr(meeting.rrule, dtstart=local_start)
        starts = rule.between(lower - duration, upper, inc=True)
    starts += meeting.additions
    excluded = {utc(v) for v in meeting.exceptions}
    result = []
    for start in sorted(set(starts)):
        if not tz.datetime_exists(start) or utc(start) in excluded:
            continue
        end = utc(start) + duration
        if utc(start) < upper and end > lower:
            result.append({'id': meeting.external_id + ':' + utc(start).isoformat(), 'title': meeting.title, 'kind': meeting.kind, 'start': utc(start).isoformat(), 'end': end.isoformat(), 'facility_id': meeting.facility_id, 'location': meeting.location, 'fixed': True, 'course_id': meeting.course_id})
    return result
