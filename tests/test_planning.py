import json
from datetime import datetime

import httpx
import pytest

from dao.catalog import facility_id
from dao.config import Settings
from dao.planning import DayPlanner


def add_class(client,student):
    ident,headers=student
    meeting={'external_id':'physics','title':'Private course title','start':'2026-12-12T10:00:00-05:00','end':'2026-12-12T11:00:00-05:00','facility_id':facility_id('bobst')}
    assert client.post(f'/api/v1/students/{ident}/classes/import',headers=headers,json={'format':'json','content':json.dumps([meeting])}).json()['imported']==1


def intent(after=None):
    goals=[{'id':'study','title':'Study','kind':'study','duration_minutes':60,'facility_ids':[facility_id('bobst')]},{'id':'gym','title':'Workout','kind':'gym','duration_minutes':45,'facility_ids':[facility_id('404')]}]
    if after:
        goals[1]['earliest']=after
    return {'activities':goals,'day_start':8,'day_end':22,'clarifications':[],'assumptions':[]}


def mocked_planner(app,replies,requests=None):
    def respond(request):
        if requests is not None:
            requests.append(json.loads(request.content))
        payload=replies.pop(0)
        return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':json.dumps(payload)}}]})
    app.state.planner=DayPlanner(Settings(deepseek_key='test-secret',deepseek_model='deepseek-flash'),httpx.MockTransport(respond))


def test_plain_language_fallback_builds_a_valid_day_without_external_data(client,student,known_hours,monkeypatch):
    monkeypatch.setattr('dao.planning.now',lambda: datetime.fromisoformat('2026-12-11T12:00:00-05:00'))
    add_class(client,student)
    ident,headers=student
    result=client.post(f'/api/v1/students/{ident}/assistant/plan',headers=headers,json={'message':'Study for 60 minutes at Bobst and workout for 45 minutes at 404 Fitness after 5pm tomorrow','date':'2026-12-12','allow_estimated_travel':True}).json()
    assert result['status']=='scheduled',result
    assert result['model']['external_data_sent'] is False
    scheduled=result['schedule']['alternatives'][0]['activities']
    assert {item['kind'] for item in scheduled}=={'study','gym','class'}
    gym=next(item for item in scheduled if item['kind']=='gym')
    assert datetime.fromisoformat(gym['start'])>=datetime.fromisoformat('2026-12-12T17:00:00-05:00')
    assert next(item for item in scheduled if item['fixed'])['start']=='2026-12-12T15:00:00+00:00'
    assert client.get(f'/api/v1/students/{ident}/assistant/plans/{result["id"]}',headers=headers).json()['id']==result['id']


def test_ai_interprets_goals_and_solver_handles_followup_without_moving_classes(app,client,student,known_hours):
    add_class(client,student)
    ident,headers=student
    sent=[]
    mocked_planner(app,[intent(),intent('2026-12-12T17:00:00-05:00')],sent)
    first=client.post(f'/api/v1/students/{ident}/assistant/plan',headers=headers,json={'message':'Plan a study session at Bobst and a workout at 404','date':'2026-12-12','authorize_external_processing':True,'allow_estimated_travel':True}).json()
    assert first['status']=='scheduled',first
    second=client.post(f'/api/v1/students/{ident}/assistant/plan',headers=headers,json={'message':'Move the workout after 5 PM. Keep the study session.','previous_plan_id':first['id'],'authorize_external_processing':True,'allow_estimated_travel':True}).json()
    assert second['status']=='scheduled',second
    assert len(second['interpreted_request']['activities'])==2
    items=second['schedule']['alternatives'][0]['activities']
    assert next(item for item in items if item['fixed'])['start']=='2026-12-12T15:00:00+00:00'
    assert datetime.fromisoformat(next(item for item in items if item['kind']=='gym')['start'])>=datetime.fromisoformat('2026-12-12T17:00:00-05:00')
    serialized=json.dumps(sent)
    assert ident not in serialized
    assert 'Private course title' not in serialized
    assert headers['X-Student-Token'] not in serialized
    assert json.loads(sent[1]['messages'][1]['content'])['previous_request']['activities'][0]['id']=='study'


def test_model_cannot_override_travel_permissions_or_invent_facilities(app,client,student,known_hours):
    ident,headers=student
    malicious=intent()
    malicious['allow_estimated_travel']=True
    bad=intent()
    bad['activities'][0]['facility_ids']=['invented']
    mocked_planner(app,[malicious,bad])
    for _ in range(2):
        result=client.post(f'/api/v1/students/{ident}/assistant/plan',headers=headers,json={'message':'Plan my day','date':'2026-12-12','authorize_external_processing':True}).json()
        assert result['status']=='needs_clarification',result
        assert result['schedule'] is None


def test_consent_and_student_ownership_are_enforced(app,client,student,known_hours):
    ident,headers=student
    sent=[]
    mocked_planner(app,[intent()],sent)
    first=client.post(f'/api/v1/students/{ident}/assistant/plan',headers=headers,json={'message':'study for 60 minutes at Bobst','date':'2026-12-12'}).json()
    assert first['model']['external_data_sent'] is False
    assert sent==[]
    another=client.post('/api/v1/students',json={}).json()
    response=client.post(f'/api/v1/students/{another["id"]}/assistant/plan',headers={'X-Student-Token':another['access_token']},json={'message':'Move the study','previous_plan_id':first['id']})
    assert response.status_code==422
    assert client.get(f'/api/v1/students/{ident}/assistant/plans/{first["id"]}').status_code==403


def test_ambiguous_times_are_clarified_and_rooms_never_claimed_reserved(client,student,known_hours):
    ident,headers=student
    url=f'/api/v1/students/{ident}/assistant/plan'
    ambiguous=client.post(url,headers=headers,json={'message':'workout after 5','date':'2026-12-12'}).json()
    assert ambiguous['status']=='needs_clarification'
    assert 'AM or PM' in ambiguous['assistant_message']
    reserved=client.post(url,headers=headers,json={'message':'study in a reserved room at Bobst for 60 minutes','date':'2026-12-12'}).json()
    assert reserved['status']=='infeasible'
    assert reserved['required_actions'][0]['code']=='confirmed_reservation_required'


def test_provider_failure_uses_honest_fallback(app,client,student,known_hours):
    def unavailable(request):
        return httpx.Response(503,json={'error':'unavailable'})
    app.state.planner=DayPlanner(Settings(deepseek_key='test'),httpx.MockTransport(unavailable))
    ident,headers=student
    result=client.post(f'/api/v1/students/{ident}/assistant/plan',headers=headers,json={'message':'study at Bobst for 60 minutes','date':'2026-12-12','authorize_external_processing':True}).json()
    assert result['status']=='scheduled',result
    assert result['model']['provider']=='deterministic_fallback'
    assert result['model']['external_data_sent'] is True


def test_explicit_empty_day_does_not_invent_default_activities(app,client,student,known_hours):
    mocked_planner(app,[{'activities':[],'clarifications':[],'assumptions':[]}])
    ident,headers=student
    result=client.post(f'/api/v1/students/{ident}/assistant/plan',headers=headers,json={'message':'Keep my day free with no flexible activities','date':'2026-12-12','authorize_external_processing':True}).json()
    assert result['status']=='scheduled',result
    assert result['schedule']['alternatives'][0]['activities']==[]


@pytest.mark.parametrize('message',['study at 3pm','study in the morning','study at Unrecognized Library','workout at 404 Fitness around 3pm','workout at 405 Fitness'])
def test_fallback_does_not_silently_ignore_unsupported_time_or_location(client,student,known_hours,message):
    ident,headers=student
    result=client.post(f'/api/v1/students/{ident}/assistant/plan',headers=headers,json={'message':message,'date':'2026-12-12'}).json()
    assert result['status']=='needs_clarification',result
    assert result['schedule'] is None
