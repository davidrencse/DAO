import hashlib
import json
from datetime import date, datetime
from typing import Literal

import httpx
from fastapi import HTTPException
from pydantic import Field, model_validator
from sqlalchemy import select

from .db import Artifact, Commitment, Entity, Record, Reservation, Task, stable
from .imports import import_classes
from .schemas import ClassImport, ClassMeeting, Strict
from .temporal import expand_meeting


class CommitmentImport(Strict):
    mode: Literal['preview', 'commit']
    format: Literal['ics', 'json']
    content: str | None = Field(default=None, max_length=2_000_000)
    items: list[ClassMeeting] | None = Field(default=None, max_length=500)


def ingest_commitments(session, student, body):
    preview = body.mode == 'preview'
    if body.format == 'ics' and preview and body.content and body.items is None:
        request = ClassImport(format='ics', content=body.content)
    elif body.format == 'json' and body.items is not None and body.content is None:
        items = [item.model_dump(mode='json') for item in body.items]
        for item in items:
            if not item['external_id'].startswith('dao-calendar:'):
                item['external_id'] = 'dao-calendar:' + item['external_id']
        request = ClassImport(format='json', content=json.dumps(items))
    else:
        raise ValueError('Preview ICS content or submit structured JSON items')
    result = import_classes(session, student, request, general=True, preview=preview)
    if not preview:
        result['issues'] = result.pop('ambiguities')
        ids = {i['external_id'] for i in items}
        result['items'] = [entry for entry in commitments(session, student) if entry['external_id'] in ids] if result['status']=='imported' else []
    return result


def commitments(session, student, day=None):
    rows = session.scalars(select(Commitment).where(Commitment.student_id==student.id)).all()
    if day is None:
        return [{'id':row.id, **row.payload, 'provenance':row.provenance} for row in rows]
    zone = session.get(Entity, student.university_id).timezone
    return sorted((m for row in rows for m in expand_meeting(row.payload, day, zone)), key=lambda m:m['start'])


class TaskIn(Strict):
    title: str = Field(min_length=1, max_length=300)
    status: Literal['open', 'completed'] = 'open'
    due_on: date | None = None
    due_at: datetime | None = None
    estimated_minutes: int | None = Field(default=None, ge=5, le=480)
    priority: int = Field(default=5, ge=1, le=100)

    @model_validator(mode='after')
    def validate_due(self):
        if self.due_at and (self.due_on or self.due_at.utcoffset() is None):
            raise ValueError('Use either a date or a timestamp with an offset')
        return self


class TaskPatch(Strict):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    status: Literal['open', 'completed'] | None = None
    due_on: date | None = None
    due_at: datetime | None = None
    estimated_minutes: int | None = Field(default=None, ge=5, le=480)
    priority: int | None = Field(default=None, ge=1, le=100)


def student_task(session, student, ident):
    row = session.get(Task, ident)
    if row is None or row.student_id!=student.id:
        raise HTTPException(404, 'Task not found')
    return row


def task_json(row):
    return {'id':row.id, **row.payload}


async def todoist_project(token, project):
    items, cursor, seen = [], None, set()
    async with httpx.AsyncClient(timeout=10, headers={'Authorization':'Bearer '+token}) as client:
        for _ in range(10):
            response = await client.get('https://api.todoist.com/api/v1/tasks', params={'project_id':project,'limit':100, **({'cursor':cursor} if cursor else {})})
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload.get('results'), list):
                raise ValueError('Invalid Todoist response')
            items.extend(payload['results'])
            cursor = payload.get('next_cursor')
            if not cursor:
                return items
            if not isinstance(cursor, str) or cursor in seen:
                break
            seen.add(cursor)
    raise ValueError('Todoist import exceeds pagination limit')


def sync_todoist(session, student, items, project):
    active = set()
    for item in items:
        if '[DAO_APPROVED_PLAN]' in (item.get('description') or ''):
            continue
        external = item['id']
        ident = stable('todoist-task', f'{student.id}:{external}')
        if ident in active:
            raise ValueError('Duplicate Todoist task in refresh')
        active.add(ident)
        row = session.get(Task, ident) or Task(id=ident, student_id=student.id, payload={})
        due = item.get('due') or {}
        target = due.get('datetime') or due.get('date')
        if target and 'T' in target:
            due_at = datetime.fromisoformat(target)
            due_on = due_at.date() if due_at.utcoffset() is None else None
            due_at = due_at if due_on is None else None
        else:
            due_on, due_at = target, None
        task = TaskIn(title=item['content'], due_on=due_on, due_at=due_at, estimated_minutes=row.payload.get('estimated_minutes'), priority=2*item.get('priority',1))
        row.payload = {**task.model_dump(mode='json'),'source':'todoist','external_id':external,'project_id':project,'available':True}
        session.add(row)
    for row in session.scalars(select(Task).where(Task.student_id==student.id)):
        if row.payload.get('project_id')==project and row.id not in active:
            row.payload = {**row.payload,'available':False}
    session.commit()
    return {'imported':len(active)}


class PlanChoice(Strict):
    schedule_id: str
    alternative_index: int = Field(ge=0, le=4)
    publish_todoist: bool = False


def plan_inputs_revision(session, student, day, task_ids, facility_ids):
    tasks = [(row.id,row.payload) for row in session.scalars(select(Task).where(Task.student_id==student.id, Task.id.in_(task_ids)).order_by(Task.id))]
    reservations = [(row.id,row.payload) for row in session.scalars(select(Reservation).where(Reservation.student_id==student.id, Reservation.state=='confirmed').order_by(Reservation.id))]
    records = [(row.id,row.payload,row.expires_at) for row in session.scalars(select(Record).where(Record.entity_id.in_(facility_ids),Record.kind.in_(('hours','closure'))).order_by(Record.id))]
    snapshot = [commitments(session,student,day), tasks, reservations, records, student.preferences]
    return hashlib.sha256(json.dumps(snapshot,sort_keys=True).encode()).hexdigest()


def chosen_key(student, day):
    return stable('chosen-day',f'{student.id}:{day}')


def schedule_for(session, student, day, ident, index):
    row = session.get(Artifact,ident)
    if not row or row.kind!='schedule' or row.payload['student_id']!=student.id or row.payload['date']!=str(day):
        raise HTTPException(404,'Schedule not found for this date')
    if index>=len(row.payload['alternatives']):
        raise ValueError('Alternative not found')
    return row.payload


def chosen_plan(session, student, day):
    row = session.get(Artifact,chosen_key(student,day))
    if not row:
        raise HTTPException(404,'No chosen plan for this date')
    choice = row.payload
    schedule = schedule_for(session,student,day,choice['schedule_id'],choice['alternative_index'])
    ids = schedule.get('input_facility_ids',[])
    revision = plan_inputs_revision(session,student,day,schedule.get('task_ids',[]),ids)
    return {**choice,'schedule':schedule,'stale':schedule.get('input_revision')!=revision}


def choose_plan(session, student, day, body):
    schedule = schedule_for(session,student,day,body.schedule_id,body.alternative_index)
    revision = plan_inputs_revision(session,student,day,schedule.get('task_ids',[]),schedule.get('input_facility_ids',[]))
    if schedule.get('input_revision')!=revision:
        raise HTTPException(409,'Planning inputs changed; generate a new plan')
    ident = chosen_key(student,day)
    row = session.get(Artifact,ident) or Artifact(id=ident,kind='chosen_day',state='ready',payload={})
    row.payload = body.model_dump()
    session.add(row)
    session.commit()
    return chosen_plan(session,student,day)


def export_calendar(plan):
    from icalendar import Calendar, Event
    cal = Calendar()
    cal.add('prodid','-//DAO//Campus Day Planner//EN')
    cal.add('version','2.0')
    activities = plan['schedule']['alternatives'][plan['alternative_index']]['activities']
    from .db import now
    for item in activities:
        if item['fixed']:
            continue
        event = Event()
        event.add('uid',f'{plan["schedule_id"]}-{plan["alternative_index"]}-{item["id"]}@dao')
        event.add('dtstamp',now())
        event.add('summary',item['title'])
        event.add('dtstart',datetime.fromisoformat(item['start']))
        event.add('dtend',datetime.fromisoformat(item['end']))
        cal.add_component(event)
    return cal.to_ical()


async def publish_approved_plan(session, plan, settings):
    if not settings.todoist_token or not settings.todoist_project:
        raise HTTPException(503, 'Todoist server connection is not configured.')
    ident = stable('todoist-plan', f'{plan["schedule_id"]}:{plan["alternative_index"]}')
    existing = session.get(Artifact, ident)
    if existing:
        return existing.payload
    schedule = plan['schedule']
    activities = schedule['alternatives'][plan['alternative_index']]['activities']
    lines = ['[DAO_APPROVED_PLAN]', f'Approved Plan {chr(65 + plan["alternative_index"])} for {schedule["date"]}', 'Times include the New York UTC offset.', '']
    for item in activities:
        lines.append(f'{item["start"]} to {item["end"]}: {item["title"]}')
        if item.get('todoist_url'):
            lines.append(item['todoist_url'])
    lines.extend(['', 'DAO schedule: ' + plan['schedule_id']])
    async with httpx.AsyncClient(timeout=20, headers={'Authorization': 'Bearer '+settings.todoist_token}) as client:
        response = await client.post('https://api.todoist.com/api/v1/tasks', headers={'X-Request-Id':ident}, json={'project_id':settings.todoist_project, 'content':f'DAO plan for {schedule["date"]} (Plan {chr(65+plan["alternative_index"])})', 'description':'\n'.join(lines)})
        response.raise_for_status()
        item = response.json()
    result = {'status':'published','url':item.get('url') or 'https://app.todoist.com/app/task/'+str(item['id'])}
    session.add(Artifact(id=ident, kind='todoist_plan_reference', state='ready', payload=result))
    session.commit()
    return result
