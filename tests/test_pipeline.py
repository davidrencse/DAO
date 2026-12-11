import json
from datetime import datetime

from sqlalchemy import select

from dao.catalog import facility_id
from dao.db import Artifact, Entity, Record
from dao.forecast import synthetic_data
from dao.schemas import DayRequest
from dao.temporal import is_open


def test_synthetic_training_reproducible_and_forecasts_never_claim_measured(client):
    assert synthetic_data().equals(synthetic_data())
    before=client.get(f'/api/v1/facilities/{facility_id("404")}/forecasts').json()
    assert before['status']=='unknown'
    trained=client.post('/api/v1/models/congestion/train-development').json()
    assert trained['metrics']['test_rows']==168
    assert trained['metrics']['mae']<.2
    after=client.get(f'/api/v1/facilities/{facility_id("404")}/forecasts').json()
    assert after['status']=='simulated'
    assert after['lower']<=after['mean']<=after['upper']
    assert after['training_provenance']['contains_real_occupancy'] is False


def test_end_to_end_class_forecast_travel_optimization_and_replanning(app,client,student,known_hours):
    ident,headers=student
    bobst=facility_id('bobst')
    gym=facility_id('404')
    client.post('/api/v1/models/congestion/train-development')
    meeting={'external_id':'math','title':'Math','start':'2026-12-12T10:00:00-05:00','end':'2026-12-12T11:00:00-05:00','facility_id':bobst}
    assert client.post(f'/api/v1/students/{ident}/classes/import',headers=headers,json={'format':'json','content':json.dumps([meeting])}).json()['imported']==1
    body={'date':'2026-12-12','allow_estimated_travel':True,'alternatives':3,'activities':[{'id':'study','title':'Study','kind':'study','duration_minutes':60,'facility_ids':[bobst],'required':True},{'id':'gym','title':'Workout','kind':'gym','duration_minutes':45,'facility_ids':[gym],'required':True}]}
    response=client.post(f'/api/v1/students/{ident}/schedules/day',headers=headers,json=body)
    assert response.status_code==200,response.text
    data=response.json()
    assert data['status']=='feasible',data
    assert len(data['alternatives'])==3
    signatures=set()
    for alternative in data['alternatives']:
        items=alternative['activities']
        signatures.add(tuple((item['id'],item['start'],item['facility_id']) for item in items))
        fixed=next(a for a in items if a['kind']=='class')
        assert fixed['start']=='2026-12-12T15:00:00+00:00'
        for item in items:
            if item['fixed']:
                continue
            assert item['forecast']['status']=='simulated'
            with app.state.sessions() as session:
                assert is_open(session,session.get(Entity,item['facility_id']),datetime.fromisoformat(item['start']),datetime.fromisoformat(item['end']))=='open'
        for a,b,travel in zip(items,items[1:],alternative['travel']):
            gap=(datetime.fromisoformat(b['start'])-datetime.fromisoformat(a['end'])).total_seconds()
            assert gap>=travel['duration_seconds']+travel['buffer_minutes']*60
    assert len(signatures)==3
    first_study=next(a for a in data['alternatives'][0]['activities'] if a['id']=='study')
    client.post(f'/api/v1/facilities/{bobst}/closures',json={'start':first_study['start'],'end':first_study['end'],'source_url':'https://library.nyu.edu/','reason':'Unexpected closure'})
    replanned=client.post(f'/api/v1/students/{ident}/schedules/replan',headers=headers,json={'day':body,'previous_schedule_id':data['id'],'reasons':['closure']}).json()
    assert replanned['status']=='feasible',replanned
    assert next(a for a in replanned['alternatives'][0]['activities'] if a['kind']=='class')['start']==fixed['start']
    assert any(change['activity_id']=='study' for change in replanned['differences'])


def test_unknown_hours_and_unknown_cross_campus_travel_are_not_scheduled(client,student,known_hours):
    ident,headers=student
    body={'date':'2026-12-12','activities':[{'id':'lab','title':'Lab','kind':'lab','duration_minutes':60,'facility_ids':[facility_id('makerspace')],'required':True}]}
    result=client.post(f'/api/v1/students/{ident}/schedules/day',headers=headers,json=body).json()
    assert result['status']=='infeasible'
    assert result['explanations'][0]['code']=='no_known_open_slot'
    body['activities']=[{'id':'a','title':'A','kind':'study','duration_minutes':60,'facility_ids':[facility_id('bobst')],'required':True},{'id':'b','title':'B','kind':'study','duration_minutes':60,'facility_ids':[facility_id('dibner')],'required':True}]
    body['allow_estimated_travel']=True
    result=client.post(f'/api/v1/students/{ident}/schedules/day',headers=headers,json=body).json()
    assert result['status']=='infeasible',result


def test_reservations_cannot_be_bypassed_and_fixed_overlap_explained(client,student,known_hours):
    ident,headers=student
    body={'date':'2026-12-12','activities':[{'id':'room','title':'Reserved study','kind':'study','duration_minutes':60,'facility_ids':[facility_id('bobst')],'requires_reservation':True,'required':True}]}
    result=client.post(f'/api/v1/students/{ident}/schedules/day',headers=headers,json=body).json()
    assert result['explanations'][0]['code']=='confirmed_reservation_required'
    classes=[{'external_id':str(i),'title':'Class','start':f'2026-12-12T10:{i*15:02}:00-05:00','end':'2026-12-12T11:00:00-05:00','facility_id':facility_id('bobst')} for i in range(2)]
    client.post(f'/api/v1/students/{ident}/classes/import',headers=headers,json={'format':'json','content':json.dumps(classes)})
    body['activities']=[]
    result=client.post(f'/api/v1/students/{ident}/schedules/day',headers=headers,json=body).json()
    assert result['explanations'][0]['code']=='fixed_overlap'


def test_events_deduplicate_classify_and_respect_conflicts(client,student,known_hours):
    ident,headers=student
    event={'name':'AI Research Seminar','start':'2026-12-12T10:00:00-05:00','end':'2026-12-12T11:00:00-05:00','location':'Bobst','registration_required':False}
    for source in ('official','second'):
        assert client.post('/api/v1/events/import',json={'source_id':source,'format':'json','content':json.dumps([event]),'source_url':'https://nyu.libcal.com/'}).json()['imported']==1
    events=client.get('/api/v1/events').json()
    assert len(events)==1
    assert 'research' in events[0]['categories']
    meeting={'external_id':'math','title':'Math','start':event['start'],'end':event['end'],'facility_id':facility_id('bobst')}
    client.post(f'/api/v1/students/{ident}/classes/import',headers=headers,json={'format':'json','content':json.dumps([meeting])})
    result=client.get(f'/api/v1/students/{ident}/event-recommendations?day=2026-12-12',headers=headers).json()
    assert result[0]['compatible'] is False
    assert 'Conflicts with academic commitment' in result[0]['reasons']


def test_student_isolation_and_validation(client,student):
    ident,headers=student
    assert client.get(f'/api/v1/students/{ident}/preferences').status_code==403
    assert client.get(f'/api/v1/students/{ident}/preferences',headers={'X-Student-Token':'wrong'}).status_code==403
    assert client.get(f'/api/v1/facilities/{facility_id("bobst")}/status?at=2026-12-12T10:00:00').status_code==422
    assert client.post(f'/api/v1/students/{ident}/schedules/day',headers=headers,json={'date':'2026-12-12','day_start':20,'day_end':8}).status_code==422
