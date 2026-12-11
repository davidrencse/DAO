import asyncio
import hashlib
import hmac
import json
import secrets

import httpx
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from typing import Annotated, Literal
from uuid import uuid4

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .catalog import NYU, entity_json, seed
from .chat import ChatRequest, reply as chat_reply
from .config import Settings
from .day_inputs import CommitmentImport, PlanChoice, publish_approved_plan, TaskIn, TaskPatch, choose_plan, chosen_plan, commitments, export_calendar, ingest_commitments, schedule_for, student_task, sync_todoist, task_json, todoist_project
from .db import Artifact, Commitment, Entity, Record, Reservation, SourceState, Student, Task, database, now, stable, stamp
from .events import discover, normalize_event, recommendations
from .forecast import TARGETS, forecast, train_baseline, train_boosted
from .imports import import_classes, parse_ics_events
from .ingestion import Incoming, Ingestion, PROVIDERS, upsert_records
from .intent import interpret_schedule
from .learning import PreferenceTrainer, apply_feedback, evaluate_preferences, training_examples
from .maps import GoogleMaps, MapsUnavailable
from .optimizer import optimize, schedule_diff
from .plan_chat import BuildingPreferences, ChatPlanRequest, chat_replan
from .planning import DayPlanner, PlanMessage, plan_day
from .reservations import LibCal, confirm, prepare
from .schemas import ActivityRequest, ClassImport, ConfirmReservation, DayRequest, FeedbackIn, Interval, ObservationIn, Preferences, PrepareReservation, QuickPlanRequest, ReplanRequest, SimulateClosureRequest, Strict, TravelRequest
from .temporal import expand_meeting, hours_for_day, is_open


class TodoistTaskIn(Strict):
    title: str = Field(min_length=1, max_length=300)


class StudentIn(Strict):
    university_id: str = NYU
    preferences: Preferences = Field(default_factory=Preferences)


class EntityIn(Strict):
    university_id: str
    kind: Literal['university','campus','building','facility','library','study_room','dining','gym','laboratory','equipment','shuttle_route','transport_stop','organization','course']
    source_key: str = Field(min_length=1,max_length=200)
    name: str = Field(min_length=1,max_length=300)
    parent_id: str | None = None
    latitude: float | None = Field(default=None,ge=-90,le=90)
    longitude: float | None = Field(default=None,ge=-180,le=180)
    timezone: str = 'America/New_York'
    aliases: list[str] = Field(default_factory=list,max_length=50)
    details: dict = Field(default_factory=dict)
    source_url: str = Field(pattern=r'^https://',max_length=2000)


class HoursIn(Strict):
    date: date
    intervals: list[Interval] = Field(default_factory=list,max_length=24)
    source_url: str = Field(pattern=r'^https://',max_length=2000)
    ttl_hours: int = Field(default=24,ge=1,le=168)


class ClosureIn(Interval):
    source_url: str = Field(pattern=r'^https://',max_length=2000)
    reason: str = Field(max_length=500)


class FeedIn(Strict):
    source_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{1,80}$')
    university_id: str = NYU
    format: Literal['json','csv','ics']
    content: str = Field(max_length=2_000_000)
    source_url: str = Field(pattern=r'^https://',max_length=2000)


class MeasurementFeed(Strict):
    source_url: str = Field(pattern=r'^https://',max_length=2000)
    observations: list[ObservationIn] = Field(min_length=1,max_length=10000)


class TrainingIn(Strict):
    authorize_external: bool = False


class LLMImportIn(Strict):
    content: str = Field(max_length=20000)
    authorize_external_processing: bool


class MatrixIn(Strict):
    origin_ids: list[str] = Field(min_length=1,max_length=10)
    destination_ids: list[str] = Field(min_length=1,max_length=10)
    mode: Literal['WALK','TRANSIT'] = 'WALK'


def create_app(settings=None):
    settings=settings or Settings.from_env()
    settings.prepare()
    engine,sessions=database(settings.database_url)
    ingestion=Ingestion(sessions)
    maps=GoogleMaps(settings,sessions)
    rooms=LibCal(settings)
    trainer=PreferenceTrainer(settings,sessions)
    planner=DayPlanner(settings)

    @asynccontextmanager
    async def lifespan(app):
        with sessions() as session:
            seed(session)
            for job in session.scalars(select(Artifact).where(Artifact.kind=='preference_training',Artifact.state=='processing')):
                job.state='needs_reconciliation'
            session.commit()
        scheduler=AsyncIOScheduler(timezone='UTC',job_defaults={'max_instances':1,'coalesce':True,'misfire_grace_time':60})
        if settings.sync_enabled:
            scheduler.add_job(ingestion.sync,'interval',hours=1,id='campus-sync')
        if settings.external_training_enabled:
            scheduler.add_job(trainer.tick,'interval',seconds=30,id='preference-training')
        scheduler.start()
        app.state.scheduler=scheduler
        yield
        scheduler.shutdown(wait=False)
        engine.dispose()

    app=FastAPI(title='DAO Campus Intelligence',version='0.1.0',lifespan=lifespan)
    app.state.sessions=sessions
    app.state.settings=settings
    app.state.ingestion=ingestion
    app.state.maps=maps
    app.state.rooms=rooms
    app.state.trainer=trainer
    app.state.planner=planner

    def session_dependency():
        with sessions() as session:
            yield session
    DB=Annotated[object,Depends(session_dependency)]

    def require_service(authorization: str | None=Header(default=None)):
        if settings.api_key and not hmac.compare_digest(authorization or '', 'Bearer '+settings.api_key):
            raise HTTPException(401,'Valid service bearer token required')

    def require_admin(authorization: str | None=Header(default=None)):
        key=settings.admin_key or settings.api_key
        if key and not hmac.compare_digest(authorization or '', 'Bearer '+key):
            raise HTTPException(403,'Administrator bearer token required')

    def get_student(student_id:str,session,token):
        student=session.get(Student,student_id)
        if not student:
            raise HTTPException(404,'Student not found')
        if not hmac.compare_digest(hashlib.sha256((token or '').encode()).hexdigest(),student.token_hash):
            raise HTTPException(403,'Student access token required')
        return student

    def get_facility(session,facility_id):
        facility=session.get(Entity,facility_id)
        if not facility:
            raise HTTPException(404,'Facility not found')
        return facility

    @app.exception_handler(ValueError)
    async def bad_value(request,error):
        return JSONResponse(status_code=422,content={'error':'validation_error','detail':str(error)[:500]})

    @app.exception_handler(IntegrityError)
    async def conflict(request,error):
        return JSONResponse(status_code=409,content={'error':'conflict','detail':'A record with this identifier already exists; retry the idempotent request'})

    @app.exception_handler(httpx.HTTPError)
    async def external_unavailable(request,error):
        return JSONResponse(status_code=503,content={'status':'unavailable','detail':'External provider request failed'})

    @app.exception_handler(MapsUnavailable)
    async def maps_unavailable(request,error):
        return JSONResponse(status_code=503,content={'status':'unavailable','detail':str(error)})

    @app.get('/health')
    def health():
        return {'status':'ok','service':'dao','version':'0.1.0'}

    prefix='/api/v1'
    public=[Depends(require_service)]

    @app.post('/api/v1/chat', dependencies=public)
    async def assistant_chat(body: ChatRequest):
        return await chat_reply(body, settings)


    admin=[Depends(require_admin)]

    @app.get(prefix+'/universities',dependencies=public)
    def universities(session:DB):
        return [entity_json(e) for e in session.scalars(select(Entity).where(Entity.kind=='university'))]

    @app.get(prefix+'/campuses',dependencies=public)
    def campuses(session:DB,university_id:str=NYU):
        return [entity_json(e) for e in session.scalars(select(Entity).where(Entity.kind=='campus',Entity.university_id==university_id))]

    @app.get(prefix+'/facilities',dependencies=public)
    def facilities(session:DB,university_id:str=NYU,kind:str|None=None,campus_id:str|None=None):
        query=select(Entity).where(Entity.university_id==university_id,Entity.kind.not_in(['university','campus','organization','course']))
        if kind:
            query=query.where(Entity.kind==kind)
        if campus_id:
            query=query.where(Entity.parent_id==campus_id)
        return [entity_json(e) for e in session.scalars(query)]

    @app.post(prefix+'/entities',dependencies=admin)
    def put_entity(body:EntityIn,session:DB):
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
        try:
            ZoneInfo(body.timezone)
        except ZoneInfoNotFoundError as error:
            raise ValueError('Unknown IANA timezone') from error
        ident=stable(body.kind,body.university_id+':'+body.source_key)
        if body.kind=='university':
            if body.parent_id:
                raise ValueError('University cannot have a parent')
            university_id=ident
        else:
            university=session.get(Entity,body.university_id)
            if not university or university.kind!='university':
                raise ValueError('University must exist before adding its entities')
            university_id=body.university_id
        if body.parent_id:
            parent=session.get(Entity,body.parent_id)
            if not parent or parent.university_id!=university_id or parent.id==ident:
                raise ValueError('Parent must exist in the same university')
        row=session.get(Entity,ident) or Entity(id=ident,university_id=university_id,kind=body.kind,name=body.name)
        for key in ('name','parent_id','latitude','longitude','timezone','aliases','details'):
            setattr(row,key,getattr(body,key))
        row.provenance={'source_url':body.source_url,'retrieved_at':stamp(),'verification':'administrator_provided'}
        session.add(row)
        session.commit()
        return entity_json(row)

    @app.get(prefix+'/facilities/{facility_id}',dependencies=public)
    def facility(facility_id:str,session:DB):
        return entity_json(get_facility(session,facility_id))

    @app.get(prefix+'/facilities/{facility_id}/hours',dependencies=public)
    def facility_hours(facility_id:str,day:date,session:DB):
        return hours_for_day(session,get_facility(session,facility_id),day)

    @app.put(prefix+'/facilities/{facility_id}/hours',dependencies=admin)
    def put_hours(facility_id:str,body:HoursIn,session:DB):
        facility=get_facility(session,facility_id)
        incoming=Incoming('hours',facility_id+':'+str(body.date),{'date':str(body.date),'intervals':[[i.start.isoformat(),i.end.isoformat()] for i in body.intervals],'authority_rank':1},body.source_url,facility_id,'administrator_provided',body.ttl_hours)
        upsert_records(session,'manual-hours',[incoming],facility.university_id)
        session.commit()
        return hours_for_day(session,facility,body.date)

    @app.post(prefix+'/facilities/{facility_id}/closures',dependencies=admin)
    def closure(facility_id:str,body:ClosureIn,session:DB):
        facility=get_facility(session,facility_id)
        incoming=Incoming('closure',hashlib.sha256(body.model_dump_json().encode()).hexdigest(),body.model_dump(mode='json'),body.source_url,facility_id,'administrator_provided',168)
        upsert_records(session,'manual-closures',[incoming],facility.university_id)
        session.commit()
        return {'status':'recorded','facility_id':facility_id}

    @app.get(prefix+'/facilities/{facility_id}/status',dependencies=public)
    def facility_status(facility_id:str,session:DB,at:datetime|None=None):
        at=at or now()
        interval=Interval(start=at,end=at+timedelta(seconds=1))
        return {'facility_id':facility_id,'at':at.isoformat(),'status':is_open(session,get_facility(session,facility_id),interval.start,interval.end)}

    @app.get(prefix+'/facilities/{facility_id}/forecasts',dependencies=public)
    def forecasts(facility_id:str,session:DB,at:datetime|None=None,target:str|None=None):
        at=at or now()
        Interval(start=at,end=at+timedelta(seconds=1))
        return forecast(session,get_facility(session,facility_id),at,target)

    @app.get(prefix+'/facilities/{facility_id}/peak-hours',dependencies=public)
    def peak_hours(facility_id:str,day:date,session:DB):
        from zoneinfo import ZoneInfo
        facility=get_facility(session,facility_id)
        values=[forecast(session,facility,datetime.combine(day,datetime.min.time(),ZoneInfo(facility.timezone))+timedelta(hours=h)) for h in range(24)]
        known=[value for value in values if value['mean'] is not None]
        return {'facility_id':facility_id,'date':str(day),'status':known[0]['status'] if known else 'unknown','peak_hours':sorted(known,key=lambda value:-value['mean'])[:3],'hourly':values}

    @app.post(prefix+'/observations',dependencies=public)
    def observation(body:ObservationIn,session:DB):
        if body.observed_at>now()+timedelta(minutes=5):
            raise ValueError('Observation timestamp is in the future')
        if body.measurement=='sensor':
            raise ValueError('Verified sensor data must be ingested through an administrator-authorized integration')
        facility=get_facility(session,body.facility_id)
        key=hashlib.sha256(body.model_dump_json().encode()).hexdigest()
        upsert_records(session,'user-observations',[Incoming('occupancy',key,body.model_dump(mode='json'),'https://dao.local/observations',facility.id,'unverified',24)],facility.university_id)
        session.commit()
        return {'status':'recorded','verification':'unverified','information_status':'estimated'}

    @app.post(prefix+'/sources/authorized-sensor/observations',dependencies=admin)
    def verified_observations(body:MeasurementFeed,session:DB):
        incoming=[]
        for observation in body.observations:
            if observation.measurement!='sensor' or observation.observed_at>now()+timedelta(minutes=5):
                raise ValueError('Authorized sensor measurements with nonfuture timestamps are required')
            facility=get_facility(session,observation.facility_id)
            key=hashlib.sha256(observation.model_dump_json().encode()).hexdigest()
            incoming.append(Incoming('occupancy',key,observation.model_dump(mode='json'),body.source_url,facility.id,'verified',24))
        universities={session.get(Entity,item.entity_id).university_id for item in incoming}
        if len(universities)!=1:
            raise ValueError('A sensor batch must belong to one university')
        upsert_records(session,'authorized-sensor',incoming,universities.pop())
        session.commit()
        return {'imported':len(incoming),'verification':'verified','information_status':'measured'}

    @app.post(prefix+'/travel-times',dependencies=public)
    async def travel_time(body:TravelRequest,session:DB):
        return await maps.between(session,body.origin_id,body.destination_id,body.mode,body.departure)

    @app.post(prefix+'/travel-matrix',dependencies=public)
    async def travel_matrix(body:MatrixIn,session:DB):
        result=[]
        for i,origin in enumerate(body.origin_ids):
            for j,destination in enumerate(body.destination_ids):
                result.append({'origin_index':i,'destination_index':j,**await maps.between(session,origin,destination,body.mode)})
        return result

    @app.get(prefix+'/places',dependencies=public)
    async def places(q:str=Query(min_length=2,max_length=200)):
        return await maps.places(q)

    @app.get(prefix+'/places/{place_id}',dependencies=public)
    async def place_details(place_id:str):
        return await maps.details(place_id)

    @app.get(prefix+'/geocode',dependencies=public)
    async def geocode(address:str=Query(min_length=2,max_length=300)):
        return await maps.geocode(address)

    @app.get(prefix+'/events',dependencies=public)
    def events(session:DB,day:date|None=None,university_id:str=NYU):
        return discover(session,university_id,day)

    @app.post(prefix+'/events/import',dependencies=admin)
    def event_import(body:FeedIn,session:DB):
        import csv,io
        if not session.get(Entity,body.university_id):
            raise ValueError('Unknown university')
        raw=parse_ics_events(body.content) if body.format=='ics' else list(csv.DictReader(io.StringIO(body.content))) if body.format=='csv' else json.loads(body.content)
        if not isinstance(raw,list) or len(raw)>1000:
            raise ValueError('Expected at most 1000 event records')
        incoming=[]
        for event in raw:
            normalized=normalize_event(event,body.source_url)
            if normalized.get('facility_id'):
                facility=get_facility(session,normalized['facility_id'])
                if facility.university_id!=body.university_id:
                    raise ValueError('Event facility belongs to another university')
            incoming.append(Incoming('event',normalized['external_id'],normalized,body.source_url,normalized.get('facility_id'),'administrator_provided'))
        upsert_records(session,body.source_id,incoming,body.university_id)
        session.commit()
        return {'imported':len(incoming)}

    @app.post(prefix+'/students',dependencies=public,status_code=201)
    def create_student(body:StudentIn,session:DB):
        university=session.get(Entity,body.university_id)
        if not university or university.kind!='university':
            raise ValueError('Unknown university')
        token=secrets.token_urlsafe(32)
        ident=str(uuid4())
        session.add(Student(id=ident,university_id=body.university_id,preferences=body.preferences.model_dump(mode='json'),token_hash=hashlib.sha256(token.encode()).hexdigest()))
        session.commit()
        return {'id':ident,'access_token':token,'university_id':body.university_id}

    @app.get(prefix+'/students/{student_id}/preferences',dependencies=public)
    def get_preferences(student_id:str,session:DB,x_student_token:str|None=Header(default=None)):
        return Preferences.model_validate(get_student(student_id,session,x_student_token).preferences)

    @app.put(prefix+'/students/{student_id}/preferences',dependencies=public)
    def put_preferences(student_id:str,body:Preferences,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        student.preferences=body.model_dump(mode='json')
        student.updated_at=stamp()
        session.commit()
        return body

    @app.patch(prefix+'/students/{student_id}/preferences/buildings',dependencies=public)
    def update_buildings(student_id:str,body:BuildingPreferences,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        for kind, ids in [('library',body.preferred_study_locations),('gym',body.preferred_gym_locations)]:
            allowed=set(session.scalars(select(Entity.id).where(Entity.university_id==student.university_id,Entity.kind==kind,Entity.id.in_(ids))))
            if len(ids)!=len(allowed):
                raise ValueError(f'Choose distinct campus {kind} facilities')
        student.preferences={**student.preferences,**body.model_dump()}
        student.updated_at=stamp()
        session.commit()
        return body

    @app.post(prefix+'/students/{student_id}/classes/import',dependencies=public)
    def classes_import(student_id:str,body:ClassImport,session:DB,x_student_token:str|None=Header(default=None)):
        return import_classes(session,get_student(student_id,session,x_student_token),body)

    @app.post(prefix+'/students/{student_id}/classes/interpret',dependencies=public)
    async def classes_interpret(student_id:str,body:LLMImportIn,session:DB,x_student_token:str|None=Header(default=None)):
        get_student(student_id,session,x_student_token)
        if not body.authorize_external_processing:
            raise ValueError('Explicit authorization required to send this text to DeepSeek')
        return await interpret_schedule(body.content,settings.deepseek_key,settings.deepseek_model)

    @app.get(prefix+'/students/{student_id}/classes',dependencies=public)
    def classes(student_id:str,session:DB,day:date|None=None,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        rows=session.scalars(select(Commitment).where(Commitment.student_id==student.id)).all()
        rows=[row for row in rows if row.payload.get('kind','class')=='class']
        return [m for row in rows for m in expand_meeting(row.payload,day,'America/New_York')] if day else [{'id':row.id,**row.payload,'provenance':row.provenance} for row in rows]

    @app.get(prefix+'/students/{student_id}/commitments',dependencies=public)
    def list_commitments(student_id:str,session:DB,day:date|None=None,x_student_token:str|None=Header(default=None)):
        return commitments(session,get_student(student_id,session,x_student_token),day)

    @app.post(prefix+'/students/{student_id}/commitments/import',dependencies=public)
    def commitment_import(student_id:str,body:CommitmentImport,session:DB,x_student_token:str|None=Header(default=None)):
        return ingest_commitments(session,get_student(student_id,session,x_student_token),body)

    @app.get(prefix+'/students/{student_id}/tasks',dependencies=public)
    def list_tasks(student_id:str,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        return [task_json(row) for row in session.scalars(select(Task).where(Task.student_id==student.id))]

    @app.post(prefix+'/students/{student_id}/tasks',dependencies=public,status_code=201)
    def create_task(student_id:str,body:TaskIn,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        row=Task(id=str(uuid4()),student_id=student.id,payload={**body.model_dump(mode='json'),'source':'manual'})
        session.add(row)
        session.commit()
        return task_json(row)

    @app.patch(prefix+'/students/{student_id}/tasks/{task_id}',dependencies=public)
    def edit_task(student_id:str,task_id:str,body:TaskPatch,session:DB,x_student_token:str|None=Header(default=None)):
        row=student_task(session,get_student(student_id,session,x_student_token),task_id)
        updates=body.model_dump(mode='json',exclude_unset=True)
        if row.payload['source']=='todoist' and updates.keys()-{'estimated_minutes'}:
            raise ValueError('Only effort can be edited for a Todoist task')
        validated=TaskIn.model_validate({**{k:row.payload[k] for k in TaskIn.model_fields},**updates})
        row.payload={**row.payload,**validated.model_dump(mode='json')}
        session.commit()
        return task_json(row)

    async def refresh_todoist(session, student):
        if not settings.todoist_token or not settings.todoist_project:
            raise HTTPException(404,'Todoist connection is missing its server token or project')
        try:
            items=await todoist_project(settings.todoist_token,settings.todoist_project)
            return sync_todoist(session,student,items,settings.todoist_project)
        except (httpx.HTTPError,ValueError,TypeError,KeyError,AttributeError):
            session.rollback()
            raise HTTPException(502,'Todoist refresh failed; existing tasks were retained')

    @app.get(prefix+'/todoist/tasks', dependencies=public)
    async def connected_todoist_tasks():
        if not settings.todoist_token or not settings.todoist_project:
            raise HTTPException(503, 'Configure the server Todoist token and project.')
        try:
            items = await todoist_project(settings.todoist_token, settings.todoist_project)
            return [{'id': str(item['id']), 'external_id': str(item['id']), 'title': item['content'], 'source': 'todoist', 'status': 'open', 'estimated_minutes': None, 'due_on': (item.get('due') or {}).get('date')} for item in items if '[DAO_APPROVED_PLAN]' not in (item.get('description') or '')]
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            raise HTTPException(502, 'Could not refresh Max’s Todoist. Try again.') from None

    async def write_connected_task(body, task_id=None):
        from urllib.parse import quote
        if not body.title.strip():
            raise HTTPException(422, 'Enter a task name.')
        if not settings.todoist_token or not settings.todoist_project:
            raise HTTPException(503, 'Todoist server connection is missing.')
        async with httpx.AsyncClient(timeout=20, headers={'Authorization':'Bearer '+settings.todoist_token}) as client:
            path = 'https://api.todoist.com/api/v1/tasks'
            if task_id:
                path += '/' + quote(task_id, safe='')
                current = await client.get(path)
                current.raise_for_status()
                if str(current.json().get('project_id')) != settings.todoist_project:
                    raise HTTPException(404, 'Task is not in Max’s shared project.')
            payload = {'content':body.title.strip()}
            if not task_id:
                payload['project_id'] = settings.todoist_project
            response = await client.post(path, json=payload)
            response.raise_for_status()
            return {'status':'saved','task':response.json()}

    @app.post(prefix+'/todoist/tasks', dependencies=public, status_code=201)
    async def add_connected_task(body:TodoistTaskIn):
        return await write_connected_task(body)

    @app.patch(prefix+'/todoist/tasks/{task_id}', dependencies=public)
    async def edit_connected_task(task_id:str,body:TodoistTaskIn):
        return await write_connected_task(body,task_id)

    @app.post(prefix+'/students/{student_id}/tasks/import/todoist',dependencies=public)
    async def import_todoist(student_id:str,session:DB,x_student_token:str|None=Header(default=None)):
        return await refresh_todoist(session,get_student(student_id,session,x_student_token))

    @app.get(prefix+'/students/{student_id}/event-recommendations',dependencies=public)
    async def event_recommendations(student_id:str,day:date,session:DB,x_student_token:str|None=Header(default=None)):
        return await recommendations(session,get_student(student_id,session,x_student_token),day,maps)

    @app.post(prefix+'/students/{student_id}/assistant/plan',dependencies=public)
    async def assistant_plan(student_id:str,body:PlanMessage,session:DB,x_student_token:str|None=Header(default=None)):
        return await plan_day(session,get_student(student_id,session,x_student_token),body,app.state.planner,maps)

    @app.get(prefix+'/students/{student_id}/assistant/plans/{plan_id}',dependencies=public)
    def assistant_plan_status(student_id:str,plan_id:str,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        row=session.get(Artifact,plan_id)
        if not row or row.kind!='day_planning' or row.payload['student_id']!=student.id:
            raise HTTPException(404,'Plan not found')
        return row.payload

    @app.post(prefix+'/students/{student_id}/schedules/day',dependencies=public)
    async def day_schedule(student_id:str,body:DayRequest,session:DB,x_student_token:str|None=Header(default=None)):
        return await optimize(session,get_student(student_id,session,x_student_token),body,maps)

    @app.post(prefix+'/students/{student_id}/schedules/quick-plan',dependencies=public)
    async def quick_plan(student_id:str,body:QuickPlanRequest,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        try:
            sync=await refresh_todoist(session,student)
            todoist={'status':'refreshed',**sync}
        except HTTPException as error:
            if error.status_code not in (404,502):
                raise
            todoist={'status':'not_connected' if error.status_code==404 else 'cached'}
        rows=session.scalars(select(Task).where(Task.student_id==student.id)).all()
        tasks=[r for r in rows if r.payload['status']=='open' and r.payload.get('available',True)]
        tasks.sort(key=lambda r:(r.payload.get('due_on') or r.payload.get('due_at') or '9999',-r.payload['priority'],r.id))
        chosen=tasks[:4]
        goals=body.activities or [ActivityRequest(id='quick-workout',title='Workout',kind='gym',duration_minutes=45)]
        zone=session.get(Entity,student.university_id).timezone
        day=DayRequest(date=body.date,timezone=zone,activities=goals,task_ids=[r.id for r in chosen],default_task_minutes=45,allow_estimated_travel=True,allow_simulated_forecasts=False,use_default_activities=False,alternatives=3)
        result=await optimize(session,student,day,maps)
        return {**result,'date':str(body.date),'quick_plan':{'todoist':todoist,'selected':len(chosen),'remaining':len(tasks)-len(chosen)}}

    @app.post(prefix+'/students/{student_id}/schedules/chat',dependencies=public)
    async def schedule_chat(student_id:str,body:ChatPlanRequest,session:DB,x_student_token:str|None=Header(default=None)):
        return await chat_replan(session,get_student(student_id,session,x_student_token),body,maps)

    @app.post(prefix+'/students/{student_id}/schedules/simulate-closure',dependencies=public)
    async def simulate_closure(student_id:str,body:SimulateClosureRequest,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        old=schedule_for(session,student,body.date,body.schedule_id,body.alternative_index)
        if not old.get('request'):
            raise ValueError('Generate a new plan before simulating a closure')
        previous=old['alternatives'][body.alternative_index]
        current=now()
        flexible=[a for a in previous['activities'] if not a['fixed'] and datetime.fromisoformat(a['start'])>current]
        target=next((a for a in flexible if a.get('task_id')),flexible[0] if flexible else None)
        if not target:
            raise ValueError('The plan needs a future flexible block to simulate a closure')
        facility=get_facility(session,target['facility_id'])
        start=datetime.fromisoformat(target['start'])
        end=datetime.fromisoformat(target['end'])+timedelta(minutes=15)
        request=DayRequest.model_validate(old['request']).model_copy(update={'alternatives':1})
        result=await optimize(session,student,request,maps,previous,closure=(facility.id,start,end),skipped=old.get('skipped_commitments',[]))
        differences=schedule_diff(previous,result['alternatives'][0]) if result['alternatives'] else []
        return {**result,'date':str(body.date),'simulation':{'facility':facility.name,'start':start.isoformat(),'end':end.isoformat(),'target':target['title']},'differences':differences}

    @app.post(prefix+'/students/{student_id}/schedules/replan',dependencies=public)
    async def replan(student_id:str,body:ReplanRequest,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        old=schedule_for(session,student,body.day.date,body.previous_schedule_id,body.previous_alternative_index)
        previous=old['alternatives'][body.previous_alternative_index]
        result=await optimize(session,student,body.day,maps,previous,skipped=old.get('skipped_commitments',[]))
        differences=schedule_diff(previous,result['alternatives'][0]) if result['alternatives'] else []
        return {**result,'previous_schedule_id':old['id'],'reasons':body.reasons,'differences':differences}

    @app.get(prefix+'/students/{student_id}/daily-plans/{day}',dependencies=public)
    def get_daily_plan(student_id:str,day:date,session:DB,x_student_token:str|None=Header(default=None)):
        return chosen_plan(session,get_student(student_id,session,x_student_token),day)

    @app.put(prefix+'/students/{student_id}/daily-plans/{day}',dependencies=public)
    async def put_daily_plan(student_id:str,day:date,body:PlanChoice,session:DB,x_student_token:str|None=Header(default=None)):
        plan = choose_plan(session,get_student(student_id,session,x_student_token),day,body)
        if body.publish_todoist:
            try:
                plan['todoist'] = await publish_approved_plan(session,plan,settings)
            except (httpx.HTTPError, ValueError, KeyError, TypeError):
                session.rollback()
                raise HTTPException(502, 'Plan saved in DAO. Sending to Todoist failed; retry approval.') from None
        return plan

    @app.get(prefix+'/students/{student_id}/daily-plans/{day}/calendar.ics',dependencies=public)
    def daily_calendar(student_id:str,day:date,session:DB,x_student_token:str|None=Header(default=None)):
        plan=chosen_plan(session,get_student(student_id,session,x_student_token),day)
        if plan['stale']:
            raise HTTPException(409,'Replan before exporting stale schedule')
        return Response(export_calendar(plan),media_type='text/calendar',headers={'Content-Disposition':f'attachment; filename="dao-{day}.ics"'})

    @app.post(prefix+'/students/{student_id}/feedback',dependencies=public)
    def feedback(student_id:str,body:FeedbackIn,session:DB,x_student_token:str|None=Header(default=None)):
        return apply_feedback(session,get_student(student_id,session,x_student_token),body)

    @app.get(prefix+'/study-rooms/availability',dependencies=public)
    async def room_availability(facility_id:str,start:datetime,end:datetime,session:DB,attendees:int=Query(default=2,ge=1,le=100),use_browser:bool=False):
        Interval(start=start,end=end)
        if (end-start).total_seconds()>86400:
            raise ValueError('Room query cannot exceed one day')
        return await rooms.availability(get_facility(session,facility_id),start,end,attendees,use_browser)

    @app.post(prefix+'/students/{student_id}/reservations/prepare',dependencies=public)
    async def reservation_prepare(student_id:str,body:PrepareReservation,session:DB,x_student_token:str|None=Header(default=None)):
        return await prepare(session,get_student(student_id,session,x_student_token),body,rooms)

    @app.post(prefix+'/students/{student_id}/reservations/{reservation_id}/confirm',dependencies=public)
    async def reservation_confirm(student_id:str,reservation_id:str,body:ConfirmReservation,session:DB,x_student_token:str|None=Header(default=None)):
        return await confirm(session,get_student(student_id,session,x_student_token),reservation_id,body,rooms)

    @app.get(prefix+'/students/{student_id}/reservations/{reservation_id}',dependencies=public)
    def reservation_status(student_id:str,reservation_id:str,session:DB,x_student_token:str|None=Header(default=None)):
        student=get_student(student_id,session,x_student_token)
        row=session.get(Reservation,reservation_id)
        if not row or row.student_id!=student.id:
            raise HTTPException(404,'Reservation not found')
        return {'id':row.id,'state':row.state,'details':row.payload,'expires_at':row.expires_at,'cancellation_assistance':{'url':row.payload['source_url'],'instructions':'Use the cancellation link in your NYU confirmation email; DAO does not mark cancellation complete without verification'}}

    @app.get(prefix+'/sources/health',dependencies=public)
    def source_health(session:DB):
        result=[]
        for provider in PROVIDERS:
            row=session.get(SourceState,provider.id)
            result.append({'id':provider.id,'state':row.state if row else 'never_synced','last_attempt':row.last_attempt if row else None,'last_success':row.last_success if row else None,'count':row.count if row else 0,'error':row.error if row else None})
        return result

    @app.post(prefix+'/sources/sync',dependencies=admin)
    async def sync(source_id:str|None=None):
        if source_id and source_id not in {provider.id for provider in ingestion.providers}:
            raise ValueError('Unknown registered source')
        return await ingestion.sync(source_id)

    @app.post(prefix+'/models/congestion/train-development',dependencies=admin)
    def train_development(session:DB,seed:int=2026):
        return train_baseline(session,settings.artifact_dir,seed)

    @app.post(prefix+'/models/congestion/{facility_id}/train',dependencies=admin)
    def train_real(facility_id:str,session:DB):
        get_facility(session,facility_id)
        return train_boosted(session,facility_id,settings.artifact_dir)

    @app.get(prefix+'/models/evaluation',dependencies=admin)
    def model_evaluation(session:DB):
        rows=session.scalars(select(Artifact).where(Artifact.kind.in_(['congestion_model','boosted_model','preference_training']))).all()
        return {'models':[{'id':row.id,'kind':row.kind,'state':row.state,'version':row.payload.get('version'),'metrics':row.payload.get('metrics',row.payload.get('evaluation')),'training_provenance':row.payload.get('training_provenance',row.payload.get('provenance'))} for row in rows], 'preference_baseline':evaluate_preferences(training_examples(session))}

    @app.post(prefix+'/models/preferences/train',dependencies=admin)
    def train_preferences(body:TrainingIn,session:DB):
        return trainer.enqueue(session,body.authorize_external)

    @app.get(prefix+'/models/preferences/jobs/{job_id}',dependencies=admin)
    def preference_job(job_id:str,session:DB):
        job=session.get(Artifact,job_id)
        if not job or job.kind!='preference_training':
            raise HTTPException(404,'Training job not found')
        return {'id':job.id,'state':job.state,**job.payload}

    @app.post(prefix+'/models/preferences/jobs/{job_id}/authorize-cost',dependencies=admin)
    def authorize_cost(job_id:str,session:DB):
        return trainer.authorize_cost(session,job_id)

    @app.get(prefix+'/integrations/status',dependencies=public)
    def integration_status():
        return {'google_maps':{'configured':bool(settings.maps_key),'daily_units':settings.maps_daily_units,'daily_budget_usd':settings.maps_daily_budget,'unit_cost_allowance_usd':settings.maps_unit_cost,'content_cache':'disabled'},'adaption':{'configured':bool(settings.adaption_key),'external_training_enabled':settings.external_training_enabled},'deepseek':{'configured':bool(settings.deepseek_key),'model':settings.deepseek_model,'day_planning':True,'per_request_authorization_required':True},'libcal':{'public_discovery':True,'authorized_api_configured':bool(settings.libcal_token),'autonomous_submission_enabled':False,'authentication':'user_handoff'},'scheduled_sync_enabled':settings.sync_enabled,'authentication':{'service_key_configured':bool(settings.api_key),'admin_key_configured':bool(settings.admin_key),'student_token_required':True},'development_only':not bool(settings.api_key and settings.admin_key)}

    return app
