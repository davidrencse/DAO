import base64
import csv
import hashlib
import io
import json
import re
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from icalendar import Calendar
from pydantic import ValidationError

from .catalog import resolve
from .db import Commitment, stable, stamp
from .schemas import ClassMeeting
from .temporal import localize


def parse_datetime(value, zone):
    if isinstance(value, date) and not isinstance(value, datetime):
        raise ValueError('All-day entries require explicit class meeting times')
    value = datetime.fromisoformat(value.replace('Z', '+00:00')) if isinstance(value, str) else value
    return localize(value, zone) if value.tzinfo is None else value


def parse_calendar(content, zone, general=False):
    output, ambiguities = [], []
    calendar = Calendar.from_ical(content)
    for item in calendar.walk('VEVENT'):
        uid = str(item.get('UID', ''))
        if general and str(item.get('TRANSP', '')).upper() == 'TRANSPARENT':
            continue
        if item.get('RECURRENCE-ID'):
            ambiguities.append({'record': uid, 'reason': 'Detached recurrence override requires review'})
            continue
        try:
            start = parse_datetime(item.decoded('DTSTART'), zone)
            end_value = item.decoded('DTEND', None)
            if end_value is None:
                duration = item.decoded('DURATION', None)
                if duration is None:
                    raise ValueError('Missing end time or duration')
                end_value = start + duration
            end = parse_datetime(end_value, zone)
            exceptions, additions = [], []
            for field, target in [('EXDATE', exceptions), ('RDATE', additions)]:
                values = item.get(field, [])
                for group in values if isinstance(values, list) else [values]:
                    for entry in group.dts:
                        target.append(parse_datetime(entry.dt, zone).isoformat())
            event_zone = getattr(start.tzinfo, 'key', None) or str(item['DTSTART'].params.get('TZID', zone))
            output.append({'external_id': uid or hashlib.sha256(item.to_ical()).hexdigest(), 'title': str(item.get('SUMMARY', 'Untitled class')), 'start': start.isoformat(), 'end': end.isoformat(), 'location': str(item.get('LOCATION', '')), 'timezone': event_zone, 'rrule': item['RRULE'].to_ical().decode() if item.get('RRULE') else None, 'exceptions': exceptions, 'additions': additions, 'status': 'cancelled' if str(item.get('STATUS', '')).upper() == 'CANCELLED' else 'confirmed'})
        except (ValueError, KeyError, TypeError) as error:
            ambiguities.append({'record': uid, 'reason': str(error)})
    if general:
        for meeting in output:
            meeting['kind'] = 'personal'
    return output, ambiguities


def parse_ics_events(content):
    calendar = Calendar.from_ical(content)
    output = []
    for event in calendar.walk('VEVENT'):
        try:
            start = parse_datetime(event.decoded('DTSTART'), 'America/New_York')
            end = parse_datetime(event.decoded('DTEND'), 'America/New_York')
            if end <= start:
                continue
            output.append({'external_id': str(event.get('UID', stable('event', str(event.get('SUMMARY')) + start.isoformat()))), 'name': str(event.get('SUMMARY', '')), 'description': str(event.get('DESCRIPTION', '')), 'organizer': str(event.get('ORGANIZER', 'NYU Libraries')), 'start': start.isoformat(), 'end': end.isoformat(), 'location': str(event.get('LOCATION', '')), 'campus': None, 'categories': [], 'registration_required': None, 'registration_url': str(event.get('URL', '')), 'application_deadline': None, 'eligibility': [], 'capacity': None, 'status': 'cancelled' if str(event.get('STATUS', '')).upper() == 'CANCELLED' else 'scheduled', 'source_url': str(event.get('URL', 'https://nyu.libcal.com/')), 'rrule': event['RRULE'].to_ical().decode() if event.get('RRULE') else None})
        except (ValueError, KeyError, TypeError):
            continue
    return output


def parse_text(content, zone):
    output, ambiguities = [], []
    pattern = re.compile(r'^(?P<course>[^|]+)\|(?P<title>[^|]+)\|(?P<start>[^|]+)\|(?P<end>[^|]+)\|(?P<location>[^|]*)(?:\|(?P<rrule>.*))?$')
    for index, line in enumerate(content.splitlines(), 1):
        if not line.strip():
            continue
        match = pattern.match(line.strip())
        if not match:
            ambiguities.append({'record': index, 'reason': 'Expected course|title|ISO start|ISO end|location|optional RRULE'})
            continue
        item = {key: value.strip() if value else None for key, value in match.groupdict().items()}
        output.append({'external_id': hashlib.sha256(line.strip().encode()).hexdigest(), 'course_id': item['course'], 'title': item['title'], 'start': item['start'], 'end': item['end'], 'location': item['location'], 'rrule': item['rrule'], 'timezone': zone})
    return output, ambiguities


def import_classes(session, student, request, *, general=False, preview=False):
    ambiguities = []
    if request.format == 'ics':
        items, ambiguities = parse_calendar(request.content, request.timezone, general)
    elif request.format == 'csv':
        items = list(csv.DictReader(io.StringIO(request.content)))
    elif request.format == 'json':
        items = json.loads(request.content)
        if not isinstance(items, list):
            raise ValueError('Expected a JSON array of class meetings')
    else:
        content = request.content
        if request.format == 'pdf':
            from pypdf import PdfReader
            raw = base64.b64decode(content, validate=True)
            reader = PdfReader(io.BytesIO(raw))
            if len(reader.pages) > 100:
                raise ValueError('PDF exceeds 100-page limit')
            content = '\n'.join(page.extract_text() or '' for page in reader.pages)
        items, ambiguities = parse_text(content, request.timezone)
    if len(items) > 500:
        raise ValueError('Import exceeds 500 meetings')
    validated, seen = [], set()
    for index, raw in enumerate(items):
        try:
            if not isinstance(raw, dict):
                raise ValueError('Expected a meeting object')
            raw = {k: v for k, v in raw.items() if v not in ('', None)}
            if not general and raw.get('kind', 'class') != 'class':
                raise ValueError('Class imports only accept classes')
            raw.setdefault('timezone', request.timezone)
            raw['start'] = parse_datetime(raw['start'], raw['timezone'])
            raw['end'] = parse_datetime(raw['end'], raw['timezone'])
            meeting = ClassMeeting.model_validate(raw)
            if meeting.rrule:
                from dateutil.rrule import rrulestr
                rrulestr(meeting.rrule, dtstart=meeting.start.astimezone(ZoneInfo(meeting.timezone)))
            if meeting.facility_id:
                entity = resolve(session, meeting.facility_id, student.university_id)
                if entity is None:
                    raise ValueError('Unknown or ambiguous facility ID')
            elif meeting.location:
                entity = resolve(session, meeting.location, student.university_id)
            else:
                entity = None
            if entity:
                if entity.kind not in ('building','facility','library','gym','dining','laboratory','study_room'):
                    raise ValueError('Location must be a campus facility')
                meeting.facility_id = entity.id
            if not general and meeting.external_id.startswith('dao-calendar:'):
                raise ValueError('Reserved commitment identifier')
            if meeting.external_id in seen:
                raise ValueError('Duplicate meeting identifier in import')
            seen.add(meeting.external_id)
            validated.append(meeting)
        except (ValueError, KeyError, TypeError, ValidationError) as error:
            ambiguities.append({'record': index, 'reason': str(error)[:300]})
    if preview:
        return {'status':'needs_review','items':[m.model_dump(mode='json') for m in validated],'issues':ambiguities}
    if ambiguities and not request.accept_unambiguous_only:
        return {'imported': 0, 'ambiguities': ambiguities, 'status': 'needs_review'}
    for meeting in validated:
        ident = stable('commitment', student.id + ':' + meeting.external_id)
        row = session.get(Commitment, ident) or Commitment(id=ident, student_id=student.id, external_id=meeting.external_id, payload={}, provenance={})
        session.add(row)
        row.payload = meeting.model_dump(mode='json')
        row.provenance = {'source_url': f'import:{request.format}', 'retrieved_at': stamp(), 'verification': 'student_provided'}
    session.commit()
    return {'imported': len(validated), 'ambiguities': ambiguities, 'status': 'imported'}
