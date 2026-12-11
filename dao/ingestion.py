import asyncio
import hashlib
import json
import os
import re
import time as monotonic
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Protocol
from urllib.parse import urljoin, urlparse
from urllib.robotparser import RobotFileParser
from xml.etree import ElementTree

import httpx
from bs4 import BeautifulSoup
from sqlalchemy import select

from .catalog import ATHLETICS_URL, LIBRARY_HOURS_URL, NYU, facility_id
from .db import Record, SourceState, now, stable, stamp
from .temporal import clock, localize

USER_AGENT = 'DAO-Campus/0.1 (+campus-data-sync; public-data-only)'
ALLOWED_HOSTS = {'library.nyu.edu', 'nyu.libcal.com', 'gonyuathletics.com', 'engage.nyu.edu', 'lu.ma', 'luma.com', 'engineering.nyu.edu', 'www.nyu.edu', 'dineoncampus.com', 'api.open-meteo.com'}


class SourceUnavailable(Exception):
    pass


class Fetcher:
    def __init__(self):
        self.cache = {}
        self.next_request = {}
        self.lock = asyncio.Lock()
        self.robots = {}

    async def get(self, url, *, html=False, ttl=300):
        host = urlparse(url).hostname
        if urlparse(url).scheme != 'https' or host not in ALLOWED_HOSTS:
            raise SourceUnavailable('Source URL is outside the approved HTTPS registry')
        cached = self.cache.get(url)
        if cached and cached[0] > monotonic.monotonic():
            return cached[1]
        async with httpx.AsyncClient(timeout=20, follow_redirects=False, headers={'User-Agent': USER_AGENT}) as client:
            if html:
                if host not in self.robots:
                    response = await client.get(f'https://{host}/robots.txt')
                    if response.status_code not in (200, 404):
                        raise SourceUnavailable('Could not verify robots access')
                    robot = RobotFileParser()
                    robot.parse(response.text.splitlines() if response.status_code == 200 else [])
                    self.robots[host] = robot
                if not self.robots[host].can_fetch(USER_AGENT, url):
                    raise SourceUnavailable('Disallowed by robots.txt')
            for attempt in range(3):
                async with self.lock:
                    delay = max(0, self.next_request.get(host, 0) - monotonic.monotonic())
                    if delay:
                        await asyncio.sleep(delay)
                    crawl_delay = (self.robots[host].crawl_delay(USER_AGENT) or 1) if host in self.robots else 1
                    self.next_request[host] = monotonic.monotonic() + max(1, crawl_delay)
                try:
                    async with client.stream('GET', url) as response:
                        if response.status_code in (429, 500, 502, 503, 504):
                            raise SourceUnavailable(f'Transient upstream HTTP {response.status_code}')
                        response.raise_for_status()
                        chunks, size = [], 0
                        async for chunk in response.aiter_bytes():
                            size += len(chunk)
                            if size > 4_000_000:
                                raise SourceUnavailable('Source exceeded 4MB limit')
                            chunks.append(chunk)
                        content = b''.join(chunks).decode('utf-8-sig')
                        if len(self.cache) >= 100:
                            self.cache.pop(next(iter(self.cache)))
                        self.cache[url] = (monotonic.monotonic() + ttl, content, stamp())
                        return content
                except (httpx.TransportError, SourceUnavailable):
                    if attempt == 2:
                        raise
                    await asyncio.sleep(2 ** attempt)
        raise SourceUnavailable('Fetch failed')


@dataclass
class Incoming:
    kind: str
    external_id: str
    payload: dict
    source_url: str
    entity_id: str | None = None
    verification: str = 'verified'
    ttl_hours: int = 24
    retrieved_at: str | None = None


class Provider(Protocol):
    id: str
    async def collect(self, fetcher: Fetcher) -> list[Incoming]: ...


def intervals_for(day, periods, zone='America/New_York'):
    result = []
    for opening, closing in periods:
        a = localize(datetime.combine(day, clock(opening)), zone)
        close_day = day + timedelta(days=1) if clock(closing) <= clock(opening) else day
        b = localize(datetime.combine(close_day, clock(closing)), zone)
        result.append([a.isoformat(), b.isoformat()])
    return result


class LibraryHoursProvider:
    id = 'nyu-library-hours'

    async def collect(self, fetcher):
        data = json.loads(await fetcher.get(LIBRARY_HOURS_URL))
        output = []
        for location in data['locations']:
            key = {'18497': 'bobst', '2898': 'dibner'}.get(str(location['lid']))
            if not key:
                continue
            for week in location['weeks']:
                for item in week.values():
                    day = date.fromisoformat(item['date'])
                    times = item['times']
                    status = times['status']
                    if status == '24hours':
                        periods = [('00:00', '24:00')]
                    elif status == 'closed':
                        periods = []
                    elif status == 'open':
                        periods = [(h['from'], h['to']) for h in times['hours']]
                    else:
                        continue
                    output.append(Incoming('hours', f'{key}:{day}', {'date': str(day), 'intervals': intervals_for(day, periods), 'authority_rank': 0, 'scope': location['name'], 'notes': BeautifulSoup(location.get('fn', ''), 'html.parser').get_text(' ', strip=True)}, LIBRARY_HOURS_URL, facility_id(key)))
        if not output:
            raise SourceUnavailable('No recognized library operating hours')
        return output


DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
TIME_PAIR = re.compile(r'(\d{1,2}(?::\d{2})?\s*[ap]m)\s*[-–]\s*(\d{1,2}(?::\d{2})?\s*[ap]m)', re.I)


def athletics_records(html, reference=None):
    soup = BeautifulSoup(html, 'html.parser')
    output = []
    for key, name in [('404', '404 Fitness'), ('palladium', 'Palladium Athletic Facility'), ('brooklyn-gym', 'Brooklyn Athletic Facility'), ('paulson', 'John A. Paulson Center')]:
        sections = [e for e in soup.select('li') if e.get_text(' ', strip=True).startswith(name + ' General Hours:') or e.get_text(' ', strip=True).startswith(name + ' Calendars:')]
        if not sections:
            continue
        section = min(sections, key=lambda e: len(e.get_text()))
        text = section.get_text(' ', strip=True)
        match = re.search(r'General Hours:\s*\w+\s+(\d+/\d+/\d+)\s*-\s*\w+\s+(\d+/\d+/\d+)\*?(.*?)(?:POOL|\*MODIFIED|Calendars:)', text)
        if not match:
            continue
        first, last = (datetime.strptime(v, '%m/%d/%y').date() for v in match.group(1, 2))
        weekly = {}
        for days, opening, closing in re.findall(r'([A-Za-z]+(?:-[A-Za-z]+)?):\s*(\d{1,2}(?::\d{2})?[ap]m)\s*-\s*(\d{1,2}(?::\d{2})?[ap]m)', match[3], re.I):
            names = days.split('-')
            if not all(n in DAY_NAMES for n in names):
                continue
            indices = range(DAY_NAMES.index(names[0]), DAY_NAMES.index(names[-1]) + 1)
            for index in indices:
                weekly[index] = [(opening, closing)]
        exceptions = {}
        for row in section.select('tr'):
            cells = row.find_all(['td', 'th'])
            if len(cells) < 2:
                continue
            dates = re.findall(r'(\d{1,2})/(\d{1,2})', cells[0].get_text())
            if not dates:
                continue
            bounds = []
            for month, day in dates:
                year = first.year if int(month) >= first.month else first.year + 1
                bounds.append(date(year, int(month), int(day)))
            content = cells[1].get_text(' ', strip=True)
            periods = [] if 'CLOSED' in content.upper() else TIME_PAIR.findall(content)
            if not periods and 'CLOSED' not in content.upper():
                continue
            day = bounds[0]
            while day <= bounds[-1]:
                exceptions[day] = periods
                day += timedelta(days=1)
        horizon_start = max(first, reference or now().date())
        horizon_end = min(max([last, *exceptions.keys()]), horizon_start + timedelta(days=60))
        day = horizon_start
        while day <= horizon_end:
            periods = exceptions.get(day, weekly.get(day.weekday()) if day <= last else None)
            if periods is not None:
                output.append(Incoming('hours', f'{key}:{day}', {'date': str(day), 'intervals': intervals_for(day, periods), 'authority_rank': 0, 'exception': day in exceptions}, ATHLETICS_URL, facility_id(key)))
            day += timedelta(days=1)
    if not output:
        raise SourceUnavailable('Recreation page structure changed; hours require review')
    return output


class RecreationProvider:
    id = 'nyu-recreation-hours'

    async def collect(self, fetcher):
        return athletics_records(await fetcher.get(ATHLETICS_URL, html=True))


class LibraryEventsProvider:
    id = 'nyu-library-events'
    url = 'https://nyu.libcal.com/ical_subscribe.php?cid=1564'

    async def collect(self, fetcher):
        from .imports import parse_ics_events
        return [Incoming('event', e['external_id'], e, self.url, e.get('facility_id')) for e in parse_ics_events(await fetcher.get(self.url))]


class JsonLdEventsProvider:
    def __init__(self, ident, url):
        self.id, self.url = ident, url

    async def collect(self, fetcher):
        from .events import normalize_event
        if not self.url:
            raise SourceUnavailable('No approved event URL configured')
        soup = BeautifulSoup(await fetcher.get(self.url, html=True), 'html.parser')
        output = []
        def walk(node):
            if isinstance(node, list):
                for child in node:
                    walk(child)
            elif isinstance(node, dict):
                if node.get('@type') == 'Event':
                    try:
                        item = normalize_event(node, self.url)
                        output.append(Incoming('event', item['external_id'], item, item['source_url']))
                    except (ValueError, KeyError):
                        pass
                for key in ('@graph', 'itemListElement', 'item'):
                    if key in node:
                        walk(node[key])
        for script in soup.select('script[type="application/ld+json"]'):
            try:
                walk(json.loads(script.get_text()))
            except json.JSONDecodeError:
                continue
        if not output:
            raise SourceUnavailable('No validated public JSON-LD events; configure an authorized feed')
        return output


PROVIDERS = [LibraryHoursProvider(), RecreationProvider(), LibraryEventsProvider(), JsonLdEventsProvider('nyu-engage', 'https://engage.nyu.edu/events'), JsonLdEventsProvider('luma-nyu', os.getenv('DAO_LUMA_URL', ''))]


def upsert_records(session, source_id, incoming, university_id=NYU):
    for item in incoming:
        ident = stable('record', f'{university_id}:{source_id}:{item.kind}:{item.external_id}')
        row = session.get(Record, ident)
        fingerprint = hashlib.sha256(json.dumps(item.payload, sort_keys=True).encode()).hexdigest()
        if row is None:
            row = Record(id=ident, university_id=university_id, kind=item.kind, source_id=source_id, external_id=item.external_id, payload={}, source_url=item.source_url, retrieved_at=stamp())
            session.add(row)
        row.entity_id = item.entity_id
        if row.fingerprint != fingerprint:
            row.payload = item.payload
            row.fingerprint = fingerprint
        row.source_url, row.retrieved_at, row.verification = item.source_url, item.retrieved_at or stamp(), item.verification
        row.expires_at = (datetime.fromisoformat(row.retrieved_at) + timedelta(hours=item.ttl_hours)).isoformat()
    session.flush()


class Ingestion:
    def __init__(self, sessions, providers=None):
        self.sessions = sessions
        self.fetcher = Fetcher()
        self.providers = providers if providers is not None else PROVIDERS
        self.lock = asyncio.Lock()

    async def sync(self, source_id=None):
        async with self.lock:
            output = []
            for provider in self.providers:
                if source_id and source_id != provider.id:
                    continue
                with self.sessions() as session:
                    health = session.get(SourceState, provider.id) or SourceState(id=provider.id)
                    session.add(health)
                    health.last_attempt = stamp()
                    try:
                        incoming = await provider.collect(self.fetcher)
                        for item in incoming:
                            cached = self.fetcher.cache.get(item.source_url)
                            if cached:
                                item.retrieved_at = cached[2]
                        upsert_records(session, provider.id, incoming)
                        health.state, health.last_success, health.error, health.count = 'healthy', stamp(), None, len(incoming)
                    except Exception as error:
                        session.rollback()
                        health = session.get(SourceState, provider.id) or SourceState(id=provider.id)
                        session.add(health)
                        health.last_attempt, health.state = stamp(), 'degraded'
                        detail = str(error) if isinstance(error, SourceUnavailable) else f'upstream HTTP {error.response.status_code}' if isinstance(error, httpx.HTTPStatusError) else 'source unavailable or invalid'
                        health.error = f'{type(error).__name__}: {detail}; authoritative data unchanged'[:300]
                    session.commit()
                    output.append({'source_id': provider.id, 'state': health.state, 'count': health.count, 'error': health.error})
            return output
