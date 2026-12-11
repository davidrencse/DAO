from sqlalchemy import select

from .db import Entity, stable, stamp

NYU = stable('university', 'nyu')
LIBRARY_URL = 'https://library.nyu.edu/locations/'
ATHLETICS_URL = 'https://gonyuathletics.com/sports/2026/8/13/nyu-athletics-facilities-hours-access-updated.aspx'
LIBRARY_HOURS_URL = 'https://nyu.libcal.com/api_hours_grid.php?iid=1287&format=json&weeks=4'

FACILITIES = [
    ('bobst', 'Elmer Holmes Bobst Library', 'library', 'manhattan', 40.7294345, -73.9994011, ['Bobst', '978'], LIBRARY_URL + 'elmer-holmes-bobst-library/'),
    ('dibner', 'Bern Dibner Library', 'library', 'brooklyn', 40.6944, -73.9857, ['Dibner', '2898'], LIBRARY_URL + 'bern-dibner-library/'),
    ('404', '404 Fitness', 'gym', 'manhattan', 40.7285, -73.9937, ['404 Fitness'], ATHLETICS_URL),
    ('palladium', 'Palladium Athletic Facility', 'gym', 'manhattan', 40.7332, -73.9884, ['Palladium'], ATHLETICS_URL),
    ('paulson', 'John A. Paulson Center', 'gym', 'manhattan', 40.7282, -73.9988, ['Paulson', '181 Mercer'], ATHLETICS_URL),
    ('brooklyn-gym', 'Brooklyn Athletic Facility', 'gym', 'brooklyn', 40.6945, -73.9862, ['BAF', '6 MetroTech'], ATHLETICS_URL),
    ('makerspace', 'NYU MakerSpace', 'laboratory', 'brooklyn', 40.6942, -73.9866, ['MakerSpace', '6 MetroTech MakerSpace'], 'https://engineering.nyu.edu/research-innovation/centers/makerspace'),
    ('tandon', 'Tandon Rogers Hall', 'building', 'brooklyn', 40.6943, -73.9866, ['Rogers Hall', '6 MetroTech Center'], 'https://engineering.nyu.edu/'),
    ('kimmel', 'Kimmel Center', 'building', 'manhattan', 40.7299, -73.9979, ['Kimmel', '60 Washington Square South'], 'https://www.nyu.edu/life/campus-resources/kimmel-center.html'),
    ('downstein', 'Downstein Dining Hall', 'dining', 'manhattan', 40.7312, -73.9947, ['Downstein', 'Weinstein'], 'https://dineoncampus.com/nyu'),
    ('lipton', 'Lipton Dining Hall', 'dining', 'manhattan', 40.7321, -73.9984, ['Lipton'], 'https://dineoncampus.com/nyu'),
]


def facility_id(key):
    return stable('facility', f'nyu:{key}')


def seed(session):
    if not session.get(Entity, NYU):
        session.add(Entity(id=NYU, university_id=NYU, kind='university', name='New York University', aliases=['NYU'], details={}, provenance={'source_url': 'https://www.nyu.edu/', 'retrieved_at': stamp(), 'verification': 'curated'}))
        session.flush()
    for key, name in [('manhattan', 'Washington Square'), ('brooklyn', 'Brooklyn')]:
        ident = stable('campus', f'nyu:{key}')
        if not session.get(Entity, ident):
            session.add(Entity(id=ident, university_id=NYU, parent_id=NYU, kind='campus', name=name, aliases=[key], details={}, provenance={'source_url': 'https://www.nyu.edu/', 'retrieved_at': stamp(), 'verification': 'curated'}))
    session.flush()
    for key, name, kind, campus, lat, lon, aliases, url in FACILITIES:
        if not session.get(Entity, facility_id(key)):
            session.add(Entity(id=facility_id(key), university_id=NYU, parent_id=stable('campus', f'nyu:{campus}'), kind=kind, name=name, latitude=lat, longitude=lon, aliases=aliases, details={'key': key, 'coordinate_status': 'estimated', 'reservation_required': False}, provenance={'source_url': url, 'retrieved_at': stamp(), 'verification': 'curated'}))
    session.commit()


def resolve(session, name, university_id=NYU):
    normalized = name.casefold().strip()
    entities = session.scalars(select(Entity).where(Entity.university_id == university_id)).all()
    matches = [e for e in entities if normalized in {e.id.casefold(), e.name.casefold(), *[a.casefold() for a in e.aliases]}]
    if matches:
        return matches[0] if len(matches) == 1 else None
    import re
    normalized = re.sub(r'[^a-z0-9]+', ' ', normalized).strip()
    for entity in entities:
        candidates = [entity.name, *entity.aliases]
        if any(len(alias) >= 5 and re.search(r'(?<!\w)' + re.escape(re.sub(r'[^a-z0-9]+', ' ', alias.casefold()).strip()) + r'(?!\w)', normalized) for alias in candidates):
            matches.append(entity)
    return matches[0] if len(matches) == 1 else None


def entity_json(entity):
    return {key: getattr(entity, key) for key in ('id', 'university_id', 'parent_id', 'kind', 'name', 'latitude', 'longitude', 'timezone', 'aliases', 'details', 'provenance')}
