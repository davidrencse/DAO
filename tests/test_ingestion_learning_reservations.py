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


def staged_trainer(app,client,student,tmp_path):
    """A PreferenceTrainer wired to an in-memory Adaption fake.

    Returns the trainer and the list of remote calls it made, in order.
    Real paid adaptation runs are recorded as ``adapt``; cost estimates as
    ``estimate``.
    """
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
            calls.append(('estimate' if kwargs.get('estimate') else 'adapt',kwargs))
            return SimpleNamespace(estimated_credits_consumed=2,run_id='adapted')
    class Scientist:
        def create(self,**kwargs):
            calls.append(('train',kwargs))
            return SimpleNamespace(id='experiment')
        def get(self,experiment_id):
            return SimpleNamespace(status='succeeded',best_win_rate=.8,download_available=True)
    trainer=PreferenceTrainer(Settings(database_url='sqlite://',external_training_enabled=True,artifact_dir=str(tmp_path)),app.state.sessions,client=SimpleNamespace(datasets=Datasets(),autoscientist=Scientist()))
    return trainer,calls


def test_adaption_documented_sdk_flow_is_staged_and_requires_cost_authorization(app,client,student,tmp_path):
    trainer,calls=staged_trainer(app,client,student,tmp_path)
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
    assert [call[0] for call in calls].count('adapt')==1


def test_overlapping_cost_approvals_never_run_the_paid_stage_twice(app,client,student,tmp_path,monkeypatch):
    """Regression for the TLA+ counterexample in spec/tla/TrainingJobPreFix.cfg.

    Two administrators approve the same estimate at once. The interleaving is
    forced deterministically: ``authorize_cost`` timestamps the approval
    between its state check and its write, and the hook below lands the
    competing approval, plus a worker tick that runs the paid ``adapt`` stage,
    exactly there. The late approval must be refused instead of resetting the
    stage and paying for a second run.
    """
    import dao.learning
    trainer,calls=staged_trainer(app,client,student,tmp_path)
    with app.state.sessions() as session:
        job=trainer.enqueue(session,True)
    trainer.tick()
    trainer.tick()
    real_stamp=dao.learning.stamp
    raced=[]
    def competing_approval_lands_first():
        if not raced:
            raced.append(True)
            with app.state.sessions() as other:
                trainer.authorize_cost(other,job['id'])
            trainer.tick()
            assert [call[0] for call in calls].count('adapt')==1
        return real_stamp()
    monkeypatch.setattr('dao.learning.stamp',competing_approval_lands_first)
    with app.state.sessions() as session:
        with pytest.raises(ValueError,match='not awaiting cost authorization'):
            trainer.authorize_cost(session,job['id'])
    assert raced
    for _ in range(4):
        trainer.tick()
    with app.state.sessions() as session:
        assert session.get(Artifact,job['id']).state=='succeeded'
    assert [call[0] for call in calls].count('adapt')==1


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


def test_browser_availability_parses_authoritative_local_times_and_checks_full_interval(app):
    from dao.reservations import LibCal
    from dao.db import Entity
    adapter=LibCal(Settings())
    async def catalog(url):
        return '',[{'id':'1','capacity':1,'name':'Room 1'}]
    async def grid(*args):
        return None
    class Browser:
        async def inspect(self,url,start,end):
            return {'slots':[{'itemId':1,'start':'2026-12-12 12:00:00','end':'2026-12-12 12:30:00'},{'itemId':1,'start':'2026-12-12 12:30:00','end':'2026-12-12 13:00:00'}]}
    adapter.room_catalog=catalog
    adapter.public_grid=grid
    adapter.browser=Browser()
    with app.state.sessions() as session:
        facility=session.get(Entity,facility_id('bobst'))
        start,end=datetime.fromisoformat('2026-12-12T12:00:00-05:00'),datetime.fromisoformat('2026-12-12T13:00:00-05:00')
        result=asyncio.run(adapter.availability(facility,start,end,1,True))
        assert result['status']=='available'
        assert result['rooms'][0]['id']=='1'
        result=asyncio.run(adapter.availability(facility,start,end+timedelta(minutes=15),1,True))
        assert result['status']=='unavailable'


def test_maps_cost_and_unit_allowances_persist_across_instances(app):
    from dao.maps import GoogleMaps,MapsUnavailable
    settings=Settings(maps_key='test-key',maps_daily_units=3,maps_daily_budget=.1,maps_unit_cost=.05)
    first=GoogleMaps(settings,app.state.sessions)
    second=GoogleMaps(settings,app.state.sessions)
    first.consume(1)
    second.consume(1)
    with pytest.raises(MapsUnavailable,match='exhausted'):
        first.consume(1)


def test_cached_source_timestamps_do_not_get_refreshed_without_retrieval(app):
    retrieved='2026-12-10T12:00:00+00:00'
    with app.state.sessions() as session:
        incoming=Incoming('hours','cached',{'date':'2026-12-12','intervals':[]},'https://nyu.libcal.com/',facility_id('bobst'),retrieved_at=retrieved)
        for _ in range(2):
            upsert_records(session,'cached-source',[incoming])
        session.commit()
        row=session.scalar(select(Record).where(Record.source_id=='cached-source'))
        assert row.retrieved_at==retrieved
        assert row.expires_at=='2026-12-11T12:00:00+00:00'


def test_verified_sensor_pipeline_trains_and_serves_boosted_occupancy(client,frozen_clock):
    import math
    at=frozen_clock.replace(minute=0,second=0,microsecond=0)-timedelta(days=28)
    observations=[]
    for index in range(224):
        timestamp=at+timedelta(hours=index*3)
        observations.append({'facility_id':facility_id('404'),'observed_at':timestamp.isoformat(),'occupancy_fraction':.5+.2*math.sin(timestamp.hour*math.pi/12),'measurement':'sensor'})
    response=client.post('/api/v1/sources/authorized-sensor/observations',json={'source_url':'https://test-sensor.example/','observations':observations})
    assert response.json()['imported']==224,response.text
    trained=client.post(f'/api/v1/models/congestion/{facility_id("404")}/train').json()
    assert trained['algorithm']=='lightgbm',trained
    result=client.get(f'/api/v1/facilities/{facility_id("404")}/forecasts').json()
    assert result['status']=='predicted'
    assert result['model_version']==trained['version']
    assert result['lower']<=result['mean']<=result['upper']


def test_reservation_claim_rejects_a_token_that_expires_during_recheck(app,client,student,known_hours,monkeypatch,frozen_clock):
    """Regression for the TLA+ counterexample in spec/tla/ReservationPreFix.cfg.

    The token is valid when confirm() starts, but the provider availability
    re-check is slow enough for the 10-minute preparation to lapse. The claim
    must refuse to authorize, and the provider must never be contacted.
    """
    from dao.db import Student
    from dao.reservations import confirm, prepare
    from dao.schemas import ConfirmReservation, PrepareReservation
    clock={'now':frozen_clock}
    for module in ('dao.db','dao.reservations'):
        monkeypatch.setattr(f'{module}.now',lambda: clock['now'])
    class SlowAdapter:
        submissions=0
        checks=0
        async def availability(self,facility,start,end,attendees=2,use_browser=False):
            self.checks+=1
            if self.checks==2:  # the re-check inside confirm(): time passes
                clock['now']+=timedelta(minutes=11)
            return {'status':'available','rooms':[{'id':'room','capacity':4}],'source_url':'https://nyu.libcal.com/reserve/dibner-group-study','checked_at':clock['now'].isoformat()}
        async def submit(self,reservation):
            self.submissions+=1
            return {'state':'authentication_required'}
    adapter=SlowAdapter()
    with app.state.sessions() as session:
        student_row=session.get(Student,student[0])
        body=PrepareReservation(facility_id=facility_id('dibner'),room_id='room',start='2026-12-12T12:00:00-05:00',end='2026-12-12T13:00:00-05:00',idempotency_key='expiring-key')
        prepared=asyncio.run(prepare(session,student_row,body,adapter))
        approval=ConfirmReservation(authorization_token=prepared['authorization_token'],explicitly_authorized=True)
        with pytest.raises(ValueError,match='expired'):
            asyncio.run(confirm(session,student_row,prepared['id'],approval,adapter))
        assert adapter.submissions==0
        assert session.get(Reservation,prepared['id']).state=='prepared'
