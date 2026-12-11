from datetime import datetime, timezone

import httpx

from dao.catalog import facility_id


def test_quick_plan_refreshes_and_simulates_without_modifying_saved_plan(app, client, student, known_hours, monkeypatch):
    ident, headers = student
    root = f'/api/v1/students/{ident}'
    day = '2026-12-12'
    instant = datetime(2026,12,11,16,tzinfo=timezone.utc)

    class Clock(datetime):
        @classmethod
        def now(cls, zone=None):
            return instant.astimezone(zone)

    monkeypatch.setattr('dao.optimizer.datetime',Clock)
    monkeypatch.setattr('dao.api.now',lambda:instant)
    object.__setattr__(app.state.settings,'todoist_student',ident)
    object.__setattr__(app.state.settings,'todoist_project','fixture-project')
    object.__setattr__(app.state.settings,'todoist_token','test-placeholder')

    async def fetch(token, project):
        assert project=='fixture-project'
        return [{'id':'task-one','content':'Problem set','due':{'date':day}}]

    monkeypatch.setattr('dao.api.todoist_project',fetch)
    meeting = {'external_id':'office','kind':'meeting','title':'Office hours','start':f'{day}T11:00:00-05:00','end':f'{day}T12:00:00-05:00','facility_id':facility_id('bobst')}
    assert client.post(root+'/commitments/import',headers=headers,json={'mode':'commit','format':'json','items':[meeting]}).json()['imported']==1
    quick = client.post(root+'/schedules/quick-plan',headers=headers,json={'date':day}).json()
    assert quick['status']=='feasible',quick
    assert quick['quick_plan']['todoist']=={'status':'refreshed','imported':1}
    old = quick['alternatives'][0]['activities']
    task = next(item for item in old if item.get('task_id'))
    assert task['estimated_minutes']==45
    assert client.get(root+'/tasks',headers=headers).json()[0]['estimated_minutes'] is None
    choice = {'schedule_id':quick['id'],'alternative_index':0}
    path = root+f'/daily-plans/{day}'
    assert client.put(path,headers=headers,json=choice).status_code==200
    preview = client.post(root+'/schedules/simulate-closure',headers=headers,json={**choice,'date':day}).json()
    assert preview['status']=='feasible',preview
    assert preview['simulation']['target']=='Problem set'
    new = preview['alternatives'][0]['activities']
    assert [a for a in new if a['fixed']]==[a for a in old if a['fixed']]
    new_task = next(item for item in new if item['id']==task['id'])
    assert new_task['facility_id']!=task['facility_id'] or new_task['start']>=preview['simulation']['end'] or new_task['end']<=preview['simulation']['start']
    assert any(change['activity_id']==task['id'] and change['change']=='moved' for change in preview['differences'])
    assert client.put(path,headers=headers,json={'schedule_id':preview['id'],'alternative_index':0}).status_code==404
    assert client.get(path,headers=headers).json()['stale'] is False

    async def unavailable(token, project):
        raise httpx.ConnectError('simulated failure')

    monkeypatch.setattr('dao.api.todoist_project',unavailable)
    fallback = client.post(root+'/schedules/quick-plan',headers=headers,json={'date':day}).json()
    assert fallback['status']=='feasible'
    assert fallback['quick_plan']['todoist']['status']=='cached'
    assert fallback['task_ids']==[task['task_id']]
