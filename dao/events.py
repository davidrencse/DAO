import hashlib
import re
from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from .db import Commitment, Entity, Record, now
from .schemas import Interval
from .temporal import expand_meeting

CATEGORIES = {
    'engineering': ['engineering', 'robotics', 'hardware', 'maker'],
    'cybersecurity': ['cybersecurity', 'security', 'ctf', 'hacking'],
    'artificial_intelligence': ['artificial intelligence', 'machine learning', 'deep learning', ' ai '],
    'entrepreneurship': ['entrepreneur', 'startup', 'venture', 'founder'],
    'networking': ['networking', 'career', 'recruiting', 'industry'],
    'fitness': ['fitness', 'workout', 'yoga', 'wellness'],
    'sports': ['sport', 'basketball', 'soccer', 'volleyball'],
    'research': ['research', 'seminar', 'symposium', 'science'],
    'arts': ['art', 'music', 'theater', 'film', 'exhibition'],
    'social': ['social', 'mixer', 'community', 'game night'],
}


def classify(text):
    text = ' ' + text.casefold() + ' '
    return [category for category, terms in CATEGORIES.items() if any(term in text for term in terms)]


def event_time(value):
    if not isinstance(value, str):
        raise ValueError('Event timestamp must be an ISO string with an offset')
    try:
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        result = parsedate_to_datetime(value)
    if result.tzinfo is None:
        raise ValueError('Event timestamp requires an offset')
    return result


def normalize_event(raw, source_url):
    if not isinstance(raw, dict):
        raise ValueError('Event must be a structured JSON object')
    if not isinstance(raw.get('name'), str) or not isinstance(raw.get('description', ''), str):
        raise ValueError('Event name and description must be text')
    for key in ('categories','eligibility'):
        value = raw.get(key, [])
        if isinstance(value, str):
            raw[key] = [part.strip() for part in value.split(',') if part.strip()]
        elif not isinstance(value, list) or any(not isinstance(item, str) for item in value):
            raise ValueError('Event categories and eligibility must be lists of text values')
    if raw.get('application_deadline'):
        event_time(raw['application_deadline'])
    start, end = event_time(raw.get('start', raw.get('startDate'))), event_time(raw.get('end', raw.get('endDate')))
    if end <= start:
        raise ValueError('Event end must follow start')
    name = raw.get('name', '').strip()
    if not name:
        raise ValueError('Event name required')
    location = raw.get('location', '')
    if isinstance(location, dict):
        location = location.get('name', '')
    organizer = raw.get('organizer', '')
    if isinstance(organizer, dict):
        organizer = organizer.get('name', '')
    description = raw.get('description', '')
    return {'external_id': str(raw.get('external_id', raw.get('@id', raw.get('url', hashlib.sha256((name.casefold() + start.isoformat()).encode()).hexdigest())))), 'name': name, 'description': description, 'organizer': organizer, 'start': start.isoformat(), 'end': end.isoformat(), 'location': location, 'facility_id': raw.get('facility_id'), 'campus': raw.get('campus'), 'categories': raw.get('categories') or classify(name + ' ' + description), 'registration_required': raw.get('registration_required'), 'registration_url': raw.get('registration_url', raw.get('url')), 'application_deadline': raw.get('application_deadline'), 'eligibility': raw.get('eligibility', []), 'capacity': raw.get('capacity'), 'status': 'cancelled' if 'cancel' in raw.get('eventStatus', raw.get('status', '')).lower() else 'scheduled', 'source_url': source_url}


def discover(session, university_id, day=None):
    from .catalog import resolve
    result, seen = [], set()
    university = session.get(Entity, university_id)
    zone = ZoneInfo(university.timezone if university else 'America/New_York')
    rows = session.scalars(select(Record).where(Record.kind == 'event', Record.university_id == university_id)).all()
    for row in rows:
        item = dict(row.payload)
        if item.get('rrule'):
            continue
        start = event_time(item['start'])
        if day and start.astimezone(zone).date() != day:
            continue
        key = (re.sub(r'\W+', '', item['name'].casefold()), int(start.timestamp() // 60), item.get('location', '').casefold())
        if key in seen:
            continue
        seen.add(key)
        facility = resolve(session, item.get('facility_id') or item.get('location', ''), university_id)
        if facility:
            item['facility_id'], item['campus'] = facility.id, facility.parent_id
        item.update(id=row.id, categories=item.get('categories') or classify(item['name'] + ' ' + item.get('description', '')), information_status='stale' if row.expires_at and event_time(row.expires_at) < now() else 'measured', provenance={'source_url': row.source_url, 'retrieved_at': row.retrieved_at, 'verification': row.verification})
        result.append(item)
    return sorted(result, key=lambda item: item['start'])


async def recommendations(session, student, day, travel):
    from .schemas import Preferences
    prefs = Preferences.model_validate(student.preferences)
    events = discover(session, student.university_id, day)
    university = session.get(Entity, student.university_id)
    meetings = [m for c in session.scalars(select(Commitment).where(Commitment.student_id == student.id)) for m in expand_meeting(c.payload, day, university.timezone)]
    if not events:
        return []
    interests = ' '.join(prefs.interests).replace('_', ' ')
    documents = [e['name'] + ' ' + e.get('description', '') for e in events]
    similarities = [0.] * len(events)
    if interests.strip():
        matrix = TfidfVectorizer(stop_words='english').fit_transform([interests] + documents)
        similarities = cosine_similarity(matrix[:1], matrix[1:])[0].tolist()
    result = []
    for event, similarity in zip(events, similarities):
        start, end = event_time(event['start']), event_time(event['end'])
        reasons = []
        if event['status'] == 'cancelled' or event['information_status'] == 'stale':
            reasons.append('Event cancelled or source stale')
        if not set(event.get('eligibility', [])) <= set(prefs.eligibility):
            reasons.append('Eligibility requirements unmet')
        if event.get('application_deadline') and event_time(event['application_deadline']) < now():
            reasons.append('Application deadline passed')
        if not event.get('facility_id'):
            reasons.append('Location unresolved; travel compatibility unknown')
        for meeting in meetings:
            a, b = event_time(meeting['start']), event_time(meeting['end'])
            if a < end and start < b:
                reasons.append('Conflicts with academic commitment')
            elif event.get('facility_id') and meeting.get('facility_id'):
                before, after, gap = (meeting['facility_id'], event['facility_id'], (start-b).total_seconds()) if b <= start else (event['facility_id'], meeting['facility_id'], (a-end).total_seconds())
                route = await travel.between(session, before, after, 'WALK', b if b <= start else end)
                if route['duration_seconds'] is None or route['duration_seconds'] + 300 > gap:
                    reasons.append('Insufficient or unknown travel time')
            else:
                reasons.append('Commitment location unresolved')
        categories = event['categories']
        score = similarity * 5 + sum(1 + prefs.category_weights.get(c, 0) for c in categories if c in prefs.interests)
        result.append({'event': event, 'score': round(score, 4), 'compatible': not reasons, 'reasons': sorted(set(reasons)), 'explanation': {'semantic_similarity': round(similarity, 4), 'matched_interests': sorted(set(categories) & set(prefs.interests))}})
    return sorted(result, key=lambda r: (not r['compatible'], -r['score']))
