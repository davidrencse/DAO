import asyncio
import hashlib
import json
import re
import secrets
from datetime import datetime, timedelta
from typing import Protocol
from urllib.parse import parse_qs, urlencode, urlparse
from uuid import uuid4

import httpx
from sqlalchemy import select, update

from .catalog import facility_id
from .db import Entity, Reservation, now, stamp
from .ingestion import Fetcher, SourceUnavailable, USER_AGENT
from .temporal import is_open, localize, merge, utc

ROOM_PAGES = {
    'bobst-individual': ('https://nyu.libcal.com/reserve/bobst-individual-study', 'bobst', 1, 1, 180, 14),
    'bobst-group': ('https://nyu.libcal.com/reserve/bobst-group-study', 'bobst', 2, None, None, 14),
    'dibner-group': ('https://nyu.libcal.com/reserve/dibner-group-study', 'dibner', 2, None, None, 60),
}


class ReservationAdapter(Protocol):
    async def availability(self, facility, start, end, attendees=2, use_browser=False): ...
    async def submit(self, reservation): ...
    async def verify(self, reservation): ...


class PublicBrowser:
    async def inspect(self, url, start, end):
        if url not in {v[0] for v in ROOM_PAGES.values()}:
            raise ValueError('Unapproved browser destination')
        from playwright.async_api import async_playwright
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(headless=True)
            context = await browser.new_context(user_agent=USER_AGENT)
            async def guard(route):
                host = urlparse(route.request.url).hostname or ''
                if route.request.is_navigation_request() and host != 'nyu.libcal.com':
                    await route.abort()
                elif route.request.method == 'POST' and urlparse(route.request.url).path == '/spaces/availability/grid':
                    form = parse_qs(route.request.post_data or '', keep_blank_values=True)
                    form['start'] = [start.date().isoformat()]
                    form['end'] = [(end.date()+timedelta(days=1)).isoformat()]
                    form['pageSize'] = ['100']
                    await route.continue_(post_data=urlencode(form, doseq=True))
                elif route.request.method not in ('GET','HEAD'):
                    await route.abort()
                else:
                    await route.continue_()
            await context.route('**/*', guard)
            page = await context.new_page()
            payloads = []
            async def response_received(response):
                if response.url == 'https://nyu.libcal.com/spaces/availability/grid' and response.status == 200:
                    try:
                        payloads.append(await response.json())
                    except ValueError:
                        pass
            page.on('response', response_received)
            try:
                await page.goto(url, wait_until='domcontentloaded', timeout=20000)
                await page.wait_for_selector('.fc', timeout=15000)
                await page.wait_for_timeout(1500)
                if not payloads:
                    return None
                return payloads[-1]
            finally:
                await context.close()
                await browser.close()


class LibCal:
    def __init__(self, settings):
        self.settings = settings
        self.fetcher = Fetcher()
        self.browser = PublicBrowser()
        self.lock = asyncio.Lock()

    async def room_catalog(self, url):
        html = await self.fetcher.get(url, html=True, ttl=600)
        rooms = []
        for block in re.findall(r'resources\.push\(\{(.*?)\}\);', html, re.S):
            eid = re.search(r'\beid:\s*(\d+)', block)
            title = re.search(r'\btitle:\s*("(?:[^"\\]|\\.)*")', block)
            capacity = re.search(r'\bcapacity:\s*(\d+)', block)
            if not (eid and title and capacity):
                continue
            rooms.append({'id':eid[1], 'name':json.loads(title[1]), 'capacity':int(capacity[1]), 'source_url':f'https://nyu.libcal.com/space/{eid[1]}'})
        return html, rooms

    async def public_grid(self, html, url, start, end):
        location = re.search(r'locationId:\s*(\d+)', html)
        group = re.search(r'groupId:\s*(\d+)', html)
        if not location or not group:
            return None
        delay = self.fetcher.robots[urlparse(url).hostname].crawl_delay(USER_AGENT) or 10
        await asyncio.sleep(min(max(delay,10),30))
        async with httpx.AsyncClient(timeout=20, headers={'User-Agent':USER_AGENT, 'Referer':url, 'X-Requested-With':'XMLHttpRequest'}) as client:
            response = await client.post('https://nyu.libcal.com/spaces/availability/grid', data={'lid':location[1], 'gid':group[1], 'eid':'-1', 'seat':0, 'seatId':0, 'zone':0, 'start':start.date().isoformat(), 'end':(end.date()+timedelta(days=1)).isoformat(), 'pageIndex':0, 'pageSize':100})
            if response.status_code != 200:
                return None
            try:
                return response.json()
            except ValueError:
                return None

    async def availability(self, facility, start, end, attendees=2, use_browser=False):
        key = 'bobst-individual' if facility.id==facility_id('bobst') and attendees==1 else 'bobst-group' if facility.id==facility_id('bobst') else 'dibner-group' if facility.id==facility_id('dibner') else None
        base = {'status':'unknown','facility_id':facility.id,'start':start.isoformat(),'end':end.isoformat(),'rooms':[],'checked_at':stamp()}
        if not key:
            return {**base,'reason':'No authorized room adapter for this facility'}
        url, _, minimum, maximum, duration, window = ROOM_PAGES[key]
        base.update(source_url=url, policy={'minimum_attendees':minimum,'maximum_attendees':maximum,'max_duration_minutes':duration,'booking_window_days':window,'verification':'public_policy; final eligibility and limits enforced by LibCal'})
        if start<now() or (start-now()).total_seconds()>window*86400 or (duration and (end-start).total_seconds()>duration*60):
            return {**base,'status':'unavailable','reason':'Outside published booking window or duration limit'}
        async with self.lock:
            try:
                html, rooms = await self.room_catalog(url)
                rooms = [room for room in rooms if room['capacity']>=attendees]
                data = await self.public_grid(html,url,start,end)
                if data is None and use_browser:
                    data = await self.browser.inspect(url,start,end)
                if not isinstance(data,dict) or not isinstance(data.get('slots'),list):
                    return {**base,'room_catalog':rooms,'reason':'Availability response inaccessible; authentication or browser handoff required','authentication_url':url}
                available = []
                parsing_unknown = False
                for room in rooms:
                    intervals=[]
                    for slot in data['slots']:
                        if str(slot.get('itemId'))!=room['id'] or slot.get('className'):
                            continue
                        try:
                            a,b = datetime.fromisoformat(slot['start']),datetime.fromisoformat(slot['end'])
                            a = localize(a,facility.timezone) if a.tzinfo is None else a
                            b = localize(b,facility.timezone) if b.tzinfo is None else b
                            intervals.append((a,b))
                        except (ValueError,KeyError):
                            parsing_unknown = True
                            continue
                    if any(a<=utc(start) and utc(end)<=b for a,b in merge(intervals)):
                        available.append(room)
                if parsing_unknown and not available:
                    return {**base,'room_catalog':rooms,'reason':'Availability contains ambiguous or unsupported timestamps'}
                return {**base,'status':'available' if available else 'unavailable','rooms':available,'reason':None,'verification':'measured_public_availability; final eligibility checked at booking'}
            except Exception as error:
                return {**base,'reason':type(error).__name__+': public availability unavailable','authentication_url':url}

    async def submit(self, reservation):
        return {'state':'authentication_required','authentication_url':reservation.payload['source_url'],'reason':'NYU NetID authentication and final submission require user handoff; autonomous submission is disabled until an authorized booking integration is configured'}

    async def verify(self,reservation):
        return {'state':reservation.state,'verified':False,'reason':'A confirmation receipt from the authenticated NYU session is required'}


async def prepare(session, student, request, adapter):
    existing=session.scalar(select(Reservation).where(Reservation.idempotency_key==request.idempotency_key))
    if existing:
        if existing.student_id!=student.id:
            raise ValueError('Idempotency key already used')
        expected=request.model_dump(mode='json')
        if any(existing.payload.get(key)!=value for key,value in expected.items() if key!='idempotency_key'):
            raise ValueError('Idempotency key belongs to different reservation details')
        return {'id':existing.id,'state':existing.state,'details':existing.payload,'authorization_token':None,'reason':'Existing preparation; authorization token is returned only once'}
    facility=session.get(Entity,request.facility_id)
    if not facility or facility.university_id!=student.university_id:
        raise ValueError('Unknown facility')
    if is_open(session,facility,request.start,request.end)!='open':
        raise ValueError('Authoritative facility hours do not confirm this interval is open')
    availability=await adapter.availability(facility,request.start,request.end,request.attendees)
    room=next((room for room in availability['rooms'] if room['id']==request.room_id),None)
    if availability['status']!='available' or room is None:
        return {'state':'not_prepared','availability':availability,'reason':'Requested room is not verified available'}
    token=secrets.token_urlsafe(32)
    ident=str(uuid4())
    payload={**request.model_dump(mode='json'),'source_url':availability['source_url'],'room':room,'availability_checked_at':availability['checked_at']}
    row=Reservation(id=ident,student_id=student.id,idempotency_key=request.idempotency_key,state='prepared',payload=payload,authorization_hash=hashlib.sha256(token.encode()).hexdigest(),expires_at=(now()+timedelta(minutes=10)).isoformat())
    session.add(row)
    session.commit()
    return {'id':ident,'state':'prepared','details':payload,'authorization_token':token,'expires_at':row.expires_at}


async def confirm(session,student,reservation_id,request,adapter):
    row=session.get(Reservation,reservation_id)
    if not row or row.student_id!=student.id:
        raise ValueError('Unknown reservation')
    if not request.explicitly_authorized or not secrets.compare_digest(hashlib.sha256(request.authorization_token.encode()).hexdigest(),row.authorization_hash):
        raise ValueError('Explicit authorization with valid preparation token is required')
    if datetime.fromisoformat(row.expires_at)<now():
        raise ValueError('Preparation expired; recheck availability')
    if row.state!='prepared':
        return {'id':row.id,'state':row.state,'details':row.payload}
    p=row.payload
    facility=session.get(Entity,p['facility_id'])
    if is_open(session,facility,datetime.fromisoformat(p['start']),datetime.fromisoformat(p['end']))!='open':
        raise ValueError('Facility hours changed; prepare again')
    availability=await adapter.availability(facility,datetime.fromisoformat(p['start']),datetime.fromisoformat(p['end']),p['attendees'])
    if not any(room['id']==p['room_id'] for room in availability['rooms']):
        raise ValueError('Availability changed or is unknown; prepare again')
    # Claim the preparation with a single compare-and-swap so that exactly one
    # concurrent confirm request reaches the provider. The claim re-checks
    # expiry: the hours and availability checks above await the provider, and
    # a token that was valid on entry may have expired by now. Without this
    # predicate an expired preparation could still authorize a submission
    # (TLA+ counterexample: spec/tla/ReservationPreFix.cfg). Both sides are
    # UTC `datetime.isoformat()` strings, so lexical order is temporal order.
    claimed_at=stamp()
    claimed=session.execute(update(Reservation).where(Reservation.id==row.id,Reservation.state=='prepared',Reservation.expires_at>=claimed_at).values(state='authorized',updated_at=claimed_at)).rowcount
    session.commit()
    if not claimed:
        session.refresh(row)
        if row.state=='prepared':
            raise ValueError('Preparation expired; recheck availability')
        return {'id':row.id,'state':row.state}
    try:
        result=await adapter.submit(row)
    except Exception:
        row.state='submission_unknown'
        session.commit()
        return {'id':row.id,'state':'submission_unknown','reason':'Do not retry submission until confirmation status is reconciled'}
    row.state=result['state']
    row.payload={**row.payload,'submission':result}
    session.commit()
    return {'id':row.id,**result}
