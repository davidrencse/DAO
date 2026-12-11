import json
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from dao.catalog import facility_id
from dao.db import Entity, Record
from dao.schemas import ClassMeeting
from dao.temporal import expand_meeting, is_open, localize, merge, subtract


def test_intervals_are_absolute_and_subtract_closures():
    a=datetime(2026,12,12,8,tzinfo=timezone.utc)
    assert subtract([(a,a+timedelta(hours=4))],[(a+timedelta(hours=1),a+timedelta(hours=2))])==[(a,a+timedelta(hours=1)),(a+timedelta(hours=2),a+timedelta(hours=4))]
    assert merge([(a,a+timedelta(hours=1)),(a+timedelta(hours=1),a+timedelta(hours=2))])==[(a,a+timedelta(hours=2))]


def test_dst_ambiguity_and_nonexistent_time_are_explicit():
    with pytest.raises(ValueError,match='Nonexistent'):
        localize(datetime(2026,3,8,2,30),'America/New_York')
    with pytest.raises(ValueError,match='Ambiguous'):
        localize(datetime(2026,11,1,1,30),'America/New_York')


def test_weekly_classes_follow_local_time_across_dst_and_exceptions():
    payload=ClassMeeting(external_id='x',title='Math',start='2026-03-02T09:00:00-05:00',end='2026-03-02T10:00:00-05:00',timezone='America/New_York',rrule='FREQ=WEEKLY;COUNT=4',exceptions=['2026-03-16T09:00:00-04:00']).model_dump(mode='json')
    assert expand_meeting(payload,date(2026,3,9),'America/New_York')[0]['start']=='2026-03-09T13:00:00+00:00'
    assert expand_meeting(payload,date(2026,3,16),'America/New_York')==[]


def test_json_import_is_idempotent_and_does_not_invent_ambiguous_times(client,student):
    ident,headers=student
    url=f'/api/v1/students/{ident}/classes/import'
    items=[{'external_id':'a','title':'Physics','start':'2026-12-12T10:00:00-05:00','end':'2026-12-12T11:00:00-05:00','location':'Bobst'}]
    for _ in range(2):
        response=client.post(url,headers=headers,json={'format':'json','content':json.dumps(items)})
        assert response.json()['imported']==1
    assert len(client.get(f'/api/v1/students/{ident}/classes',headers=headers).json())==1
    response=client.post(url,headers=headers,json={'format':'text','content':'Math MW 10 am Bobst'})
    assert response.json()['status']=='needs_review'
    assert response.json()['imported']==0


def test_ics_import_keeps_exdates_and_rejects_all_day_classes(client,student):
    ident,headers=student
    content='BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:weekly\nSUMMARY:Math\nDTSTART;TZID=America/New_York:20261207T100000\nDTEND;TZID=America/New_York:20261207T110000\nRRULE:FREQ=WEEKLY;COUNT=3\nEXDATE;TZID=America/New_York:20261214T100000\nLOCATION:Bobst\nEND:VEVENT\nEND:VCALENDAR'
    response=client.post(f'/api/v1/students/{ident}/classes/import',headers=headers,json={'format':'ics','content':content})
    assert response.json()['imported']==1,response.text
    assert client.get(f'/api/v1/students/{ident}/classes?day=2026-12-14',headers=headers).json()==[]
    assert len(client.get(f'/api/v1/students/{ident}/classes?day=2026-12-21',headers=headers).json())==1


def test_hours_unknown_stale_overnight_and_closure(app,client,known_hours):
    bobst=facility_id('bobst')
    assert client.get(f'/api/v1/facilities/{facility_id("makerspace")}/hours?day=2026-12-12').json()['status']=='unknown'
    with app.state.sessions() as session:
        rows=session.scalars(select(Record).where(Record.entity_id==bobst,Record.kind=='hours')).all()
        for row in rows:
            if row.payload['date']=='2026-12-11':
                row.payload={**row.payload,'intervals':[['2026-12-11T20:00:00-05:00','2026-12-12T02:00:00-05:00']]}
            elif row.payload['date']=='2026-12-12':
                row.payload={**row.payload,'intervals':[]}
        session.commit()
        facility=session.get(Entity,bobst)
        assert is_open(session,facility,datetime.fromisoformat('2026-12-12T00:30:00-05:00'),datetime.fromisoformat('2026-12-12T01:30:00-05:00'))=='open'
    response=client.post(f'/api/v1/facilities/{bobst}/closures',json={'start':'2026-12-12T00:45:00-05:00','end':'2026-12-12T01:00:00-05:00','source_url':'https://library.nyu.edu/','reason':'Emergency closure'})
    assert response.status_code==200
    assert client.get(f'/api/v1/facilities/{bobst}/status',params={'at':'2026-12-12T00:50:00-05:00'}).json()['status']=='closed'
