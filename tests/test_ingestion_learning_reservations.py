import asyncio
import json
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from dao.catalog import NYU, facility_id
from dao.config import Settings
from dao.db import Artifact, Record, Reservation
from dao.ingestion import Incoming, Ingestion, LibraryHoursProvider, athletics_records, upsert_records
from dao.learning import PreferenceTrainer


class FakeFetcher:
    async def get(self,*args,**kwargs):
        return json.dumps({'locations':[{'lid':18497,'name':'Floors Mezzanine - 10','fn':'','weeks':[{'Friday':{'date':'2026-12-11','times':{'status':'open','hours':[{'from':'7am','to':'1am'}]}},'Saturday':{'date':'2026-12-12','times':{'status':'closed'}}}]},{'lid':2898,'name':'Dibner','fn':'','weeks':[{'Friday':{'date':'2026-12-11','times':{'status':'24hours'}}}]}]})


def test_library_provider_actual_contract_scoped_overnight_and_closed():
    incoming=asyncio.run(LibraryHoursProvider().collect(FakeFetcher()))
    assert len(incoming)==3
    assert incoming[0].entity_id==facility_id('bobst')
    assert incoming[0].payload['intervals'][0][1]=='2026-12-12T01:00:00-05:00'
    assert incoming[0].payload['scope']=='Floors Mezzanine - 10'
    assert incoming[1].payload['intervals']==[]
    assert incoming[2].payload['intervals'][0][1]=='2026-12-12T00:00:00-05:00'


def test_recreation_semester_hours_and_winter_exceptions():
    html='<ul><li>404 Fitness General Hours: Mon 8/31/26 - Sun 3/28/27* Monday-Thursday: 6am - 10:30pm Friday: 6am - 8pm Saturday-Sunday: 8am - 8pm *MODIFIED HOURS<table><tr><th>Date</th><th>Facility Hours</th></tr><tr><td>Wed 12/23 - Sun 1/3</td><td>CLOSED</td></tr><tr><td>Mon 1/4 - Fri 1/8</td><td>8am - 7pm</td></tr></table></li></ul>'
    data=athletics_records(html,date(2026,12,11))
    by_day={record.payload['date']:record.payload for record in data}
    assert by_day['2026-12-11']['intervals'][0][0].endswith('06:00:00-05:00')
    assert by_day['2027-01-01']['intervals']==[]
    assert by_day['2027-01-04']['intervals'][0][0].endswith('08:00:00-05:00')


def test_sync_idempotency_provenance_and_failed_source_preserves_records(app):
    class Provider:
        id='test-source'
        fail=False
        async def collect(self,fetcher):
            if self.fail:
                raise ValueError('bad source')
            return [Incoming('event','e',{'name':'Event'},'https://nyu.libcal.com/')]
    provider=Provider()
    ingestion=Ingestion(app.state.sessions,[provider])
    for _ in range(2):
        assert asyncio.run(ingestion.sync())[0]['state']=='healthy'
    provider.fail=True
    assert asyncio.run(ingestion.sync())[0]['state']=='degraded'
    with app.state.sessions() as session:
        records=session.scalars(select(Record).where(Record.source_id=='test-source')).all()
        assert len(records)==1
        assert records[0].retrieved_at and records[0].source_url and records[0].verification=='verified'


def test_preference_training_filters_consent_and_never_exports_student_ids(app,client,student):
    ident,headers=student
    prefs=client.get(f'/api/v1/students/{ident}/preferences',headers=headers).json()
    prefs['external_training_consent']=True
    client.put(f'/api/v1/students/{ident}/preferences',headers=headers,json=prefs)
    for i in range(12):
        result=client.post(f'/api/v1/students/{ident}/feedback',headers=headers,json={'signal':'accepted' if i%2 else 'rejected','category':'research','consent':i!=0})
        assert result.status_code==200
    job=client.post('/api/v1/models/preferences/train',json={'authorize_external':False}).json()
    assert job['examples']==11
    assert job['state']=='exported'
    assert job['evaluation']['external_model_evaluated'] is False
    text=open(job['path']).read()
    assert ident not in text and 'access_token' not in text
    assert 'instruction,response' in text
    assert job['provenance']['contains_student_identifiers'] is False


def test_adaption_documented_sdk_flow_is_staged_and_requires_cost_authorization(app,client,student,tmp_path):
    ident,headers=student
    prefs=client.get(f'/api/v1/students/{ident}/preferences',headers=headers).json()
    prefs['external_training_consent']=True
    client.put(f'/api/v1/students/{ident}/preferences',headers=headers,json=prefs)
    for _ in range(12):
        client.post(f'/api/v1/students/{ident}/feedback',headers=headers,json={'signal':'accepted','category':'engineering','consent':True})
    calls=[]
    class Datasets:
        def upload_file(self,path,**kwargs):
            calls.append(('upload',kwargs))
            return SimpleNamespace(dataset_id='dataset')
        def get_status(self,dataset_id):
            return SimpleNamespace(status='succeeded',row_count=10)
        def adapt(self,dataset_id,**kwargs):
            calls.append(('adapt',kwargs))
            return SimpleNamespace(estimated_credits_consumed=2,run_id='adapted')
    class Scientist:
        def create(self,**kwargs):
            calls.append(('train',kwargs))
            return SimpleNamespace(id='experiment')
        def get(self,experiment_id):
            return SimpleNamespace(status='succeeded',best_win_rate=.8,download_available=True)
    trainer=PreferenceTrainer(Settings(database_url='sqlite://',external_training_enabled=True,artifact_dir=str(tmp_path)),app.state.sessions,client=SimpleNamespace(datasets=Datasets(),autoscientist=Scientist()))
    with app.state.sessions() as session:
        job=trainer.enqueue(session,True)
    trainer.tick()
    trainer.tick()
    with app.state.sessions() as session:
        row=session.get(Artifact,job['id'])
        assert row.state=='awaiting_authorization'
        assert not any(call[0]=='train' for call in calls)
        trainer.authorize_cost(session,job['id'])
    for _ in range(4):
        trainer.tick()
    with app.state.sessions() as session:
        assert session.get(Artifact,job['id']).state=='succeeded'
    assert next(call[1] for call in calls if call[0]=='train')['idempotency_key']==job['id']


def test_reservation_explicit_authorization_idempotency_and_handoff(app,client,student,known_hours):
    ident,headers=student
    class Adapter:
        calls=0
        async def availability(self,facility,start,end,attendees=2,use_browser=False):
            return {'status':'available','rooms':[{'id':'room','capacity':4}],'source_url':'https://nyu.libcal.com/reserve/dibner-group-study','checked_at':datetime.now(timezone.utc).isoformat()}
        async def submit(self,reservation):
            self.calls+=1
            return {'state':'authentication_required','authentication_url':reservation.payload['source_url']}
    adapter=Adapter()
    from dao.reservations import confirm,prepare
    from dao.schemas import ConfirmReservation,PrepareReservation
    from dao.db import Student
    with app.state.sessions() as session:
        student_row=session.get(Student,ident)
        body=PrepareReservation(facility_id=facility_id('dibner'),room_id='room',start='2026-12-12T12:00:00-05:00',end='2026-12-12T13:00:00-05:00',idempotency_key='unique-key')
        first=asyncio.run(prepare(session,student_row,body,adapter))
        second=asyncio.run(prepare(session,student_row,body,adapter))
        assert first['id']==second['id']
        assert second['authorization_token'] is None
        with pytest.raises(ValueError,match='Explicit authorization'):
            asyncio.run(confirm(session,student_row,first['id'],ConfirmReservation(authorization_token=first['authorization_token'],explicitly_authorized=False),adapter))
        approved=ConfirmReservation(authorization_token=first['authorization_token'],explicitly_authorized=True)
        result=asyncio.run(confirm(session,student_row,first['id'],approved,adapter))
        assert result['state']=='authentication_required'
        asyncio.run(confirm(session,student_row,first['id'],approved,adapter))
        assert adapter.calls==1
        assert session.get(Reservation,first['id']).state!='confirmed'
