from datetime import datetime, timezone

from dao.catalog import facility_id


def test_chat_skips_one_occurrence_and_resolves_an_activity(client, student, known_hours, monkeypatch):
    instant = datetime(2026,12,11,16,tzinfo=timezone.utc)
    monkeypatch.setattr('dao.plan_chat.now', lambda: instant)
    monkeypatch.setattr('dao.planning.now', lambda: instant)

    class Clock(datetime):
        @classmethod
        def now(cls, zone=None):
            return instant.astimezone(zone)

    monkeypatch.setattr('dao.optimizer.datetime', Clock)
    ident, headers = student
    root = f'/api/v1/students/{ident}'
    day = '2026-12-12'
    meetings = [dict(external_id=title,title=title,start=f'{day}T{hour}:00:00-05:00',end=f'{day}T{hour+1}:00:00-05:00',facility_id=facility_id('bobst')) for title,hour in [('Physics',10),('Calculus',12)]]
    imported = client.post(root+'/commitments/import',headers=headers,json={'mode':'commit','format':'json','items':meetings})
    assert imported.json()['imported']==2
    draft = client.post(root+'/schedules/quick-plan',headers=headers,json={'date':day}).json()
    assert draft['status']=='feasible'
    body = {'date':day,'schedule_id':draft['id'],'message':'Skip class and work out'}
    assert client.post(root+'/schedules/chat',headers=headers,json=body).json()['status']=='needs_clarification'
    body['message'] = "I'm not going to Physics, work out at 404 Fitness after 5pm instead"
    chat = client.post(root+'/schedules/chat',headers=headers,json=body).json()
    assert chat['status']=='feasible',chat
    updated = chat['schedule']
    activities = updated['alternatives'][0]['activities']
    assert [a['title'] for a in activities if a['fixed']]==['Calculus']
    gym = next(a for a in activities if a['kind']=='gym')
    assert gym['facility_id']==facility_id('404')
    assert datetime.fromisoformat(gym['start'])>=datetime.fromisoformat(f'{day}T17:00:00-05:00')
    assert len(client.get(root+'/commitments',headers=headers,params={'day':day}).json())==2
    assert client.get(root+f'/daily-plans/{day}',headers=headers).status_code==404
    body.update(schedule_id=updated['id'],message='Move the workout after 6pm')
    next_draft = client.post(root+'/schedules/chat',headers=headers,json=body).json()
    assert next_draft['status']=='feasible',next_draft
    assert next_draft['schedule']['skipped_commitments']==updated['skipped_commitments']


def test_building_prefs_are_validated_and_used_by_solver(client, student, known_hours):
    ident, headers = student
    root = f'/api/v1/students/{ident}'
    path = root+'/preferences/buildings'
    prefs = {'preferred_study_locations':[facility_id('404')],'preferred_gym_locations':[facility_id('palladium')]}
    assert client.patch(path,headers=headers,json=prefs).status_code==422
    prefs['preferred_study_locations'] = [facility_id('bobst')]
    assert client.patch(path,headers=headers,json=prefs).json()==prefs
    result = client.post(root+'/schedules/quick-plan',headers=headers,json={'date':'2026-12-12'}).json()
    assert result['status']=='feasible'
    assert result['alternatives'][0]['activities'][0]['facility_id']==facility_id('palladium')
