from datetime import datetime, timezone

from icalendar import Calendar

from dao.catalog import facility_id
from dao.day_inputs import sync_todoist
from dao.db import Student


DAY = '2026-12-12'


def test_import_plan_choose_and_replan(client, student, known_hours, monkeypatch):
    class Clock(datetime):
        @classmethod
        def now(cls, zone=None):
            return datetime(2026,12,11,16,tzinfo=timezone.utc).astimezone(zone)

    monkeypatch.setattr('dao.optimizer.datetime', Clock)
    ident, headers = student
    root = f'/api/v1/students/{ident}'
    items = [{'external_id':'appointment','title':'Office hours','kind':'meeting','start':f'{DAY}T11:00:00-05:00','end':f'{DAY}T12:00:00-05:00','facility_id':facility_id('bobst')}]
    for _ in range(2):
        result = client.post(root+'/commitments/import',headers=headers,json={'mode':'commit','format':'json','items':items})
        assert result.json()['imported']==1, result.text
    assert len(client.get(root+'/commitments',headers=headers).json())==1
    assert client.get(root+'/classes',headers=headers).json()==[]
    task = client.post(root+'/tasks',headers=headers,json={'title':'Problem set','estimated_minutes':45,'due_on':DAY}).json()
    other = client.post('/api/v1/students',json={}).json()
    assert client.patch(f'/api/v1/students/{other["id"]}/tasks/{task["id"]}',headers={'X-Student-Token':other['access_token']},json={'estimated_minutes':60}).status_code==404
    day = {'date':DAY,'task_ids':[task['id']],'use_default_activities':False,'alternatives':2}
    first = client.post(root+'/schedules/day',headers=headers,json=day).json()
    assert first['status']=='feasible', first
    second = first['alternatives'][1]['activities']
    assert next(item for item in second if item['fixed'])['kind']=='meeting'
    assert next(item for item in second if not item['fixed'])['task_id']==task['id']
    path = root+f'/daily-plans/{DAY}'
    choice = {'schedule_id':first['id'],'alternative_index':1}
    assert client.put(path,headers=headers,json=choice).status_code==200
    assert client.get(path,headers=headers).json()['alternative_index']==1
    export = Calendar.from_ical(client.get(path+'/calendar.ics',headers=headers).content)
    assert [str(item['SUMMARY']) for item in export.walk('VEVENT')]==['Problem set']
    items[0]['status'] = 'cancelled'
    assert client.post(root+'/commitments/import',headers=headers,json={'mode':'commit','format':'json','items':items}).json()['imported']==1
    assert client.get(path,headers=headers).json()['stale'] is True
    assert client.put(path,headers=headers,json=choice).status_code==409
    updated = client.post(root+'/schedules/replan',headers=headers,json={'day':day,'previous_schedule_id':first['id'],'previous_alternative_index':1,'reasons':['student_change']}).json()
    assert updated['status']=='feasible', updated
    assert not any(item['fixed'] for item in updated['alternatives'][0]['activities'])
    assert any(change['change']=='removed' and change['before']['kind']=='meeting' for change in updated['differences'])
    assert client.get(path,headers=headers).json()['schedule_id']==first['id']


def test_calendar_preview_does_not_write_and_free_events_do_not_block(client, student):
    ident, headers = student
    root = f'/api/v1/students/{ident}/commitments'
    content = ('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Office hours\r\n'
               'DTSTART;TZID=America/New_York:20261212T100000\r\nDTEND;TZID=America/New_York:20261212T110000\r\nLOCATION:Bobst\r\nEND:VEVENT\r\n'
               'BEGIN:VEVENT\r\nUID:b\r\nSUMMARY:Free\r\nTRANSP:TRANSPARENT\r\nDTSTART:20261212T150000Z\r\nDTEND:20261212T160000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')
    result = client.post(root+'/import',headers=headers,json={'mode':'preview','format':'ics','content':content}).json()
    assert len(result['items'])==1
    assert result['items'][0]['facility_id']==facility_id('bobst')
    assert client.get(root,headers=headers).json()==[]
    assert client.post(root+'/import',headers=headers,json={'mode':'commit','format':'json','items':result['items']*2}).json()['imported']==0
    assert client.get(root,headers=headers).json()==[]


def test_todoist_refresh_preserves_local_effort(app, client, student):
    ident, headers = student
    root = f'/api/v1/students/{ident}/tasks'
    with app.state.sessions() as session:
        source = [{'id':'external','content':'Assignment','due':{'date':DAY}}]
        assert sync_todoist(session,session.get(Student,ident),source,'project')['imported']==1
    result = client.get(root,headers=headers).json()[0]
    assert client.patch(root+'/'+result['id'],headers=headers,json={'estimated_minutes':60}).json()['estimated_minutes']==60
    with app.state.sessions() as session:
        sync_todoist(session,session.get(Student,ident),source,'project')
    assert client.get(root,headers=headers).json()[0]['estimated_minutes']==60
    with app.state.sessions() as session:
        sync_todoist(session,session.get(Student,ident),[],'project')
    assert client.get(root,headers=headers).json()[0]['available'] is False
