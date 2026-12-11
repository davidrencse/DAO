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


def test_single_todoist_connection_works_for_every_device(app, client, student, monkeypatch):
    object.__setattr__(app.state.settings, 'todoist_token', 'test-token')
    object.__setattr__(app.state.settings, 'todoist_project', 'max-project')
    calls = []

    async def fetch(token, project):
        calls.append(project)
        return [{'id': 'max-task', 'content': 'Read chapter'}]

    monkeypatch.setattr('dao.api.todoist_project', fetch)
    first_id, first_headers = student
    second = client.post('/api/v1/students', json={}).json()
    profiles = [(first_id, first_headers), (second['id'], {'X-Student-Token': second['access_token']})]
    for ident, headers in profiles:
        root = f'/api/v1/students/{ident}'
        assert client.post(root + '/tasks/import/todoist', headers=headers).json() == {'imported': 1}
        tasks = client.get(root + '/tasks', headers=headers).json()
        assert tasks[0]['title'] == 'Read chapter'
        assert client.patch(root + '/tasks/' + tasks[0]['id'], headers=headers, json={'status':'completed'}).status_code == 422
    assert calls == ['max-project', 'max-project']


def test_quick_plan_has_three_distinct_proposals_with_requested_plan(client, student, known_hours):
    ident, headers = student
    result = client.post(f'/api/v1/students/{ident}/schedules/quick-plan', headers=headers, json={
        'date': '2026-12-12',
        'activities': [{'id': 'user-added', 'title': 'Prepare presentation', 'kind': 'study', 'duration_minutes': 45, 'facility_ids': [facility_id('bobst')], 'required': True}],
    }).json()
    assert result['status'] == 'feasible', result
    assert len(result['alternatives']) == 3
    meetings = [next(a for a in alternative['activities'] if a['id'] == 'user-added') for alternative in result['alternatives']]
    starts = [datetime.fromisoformat(a['start']) for a in meetings]
    assert all(abs((a-b).total_seconds()) >= 1800 for i,a in enumerate(starts) for b in starts[i+1:])


def test_approved_plan_publishes_once_and_is_not_reimported(app, monkeypatch):
    import asyncio
    from dao.day_inputs import publish_approved_plan
    object.__setattr__(app.state.settings, 'todoist_token', 'test-token')
    object.__setattr__(app.state.settings, 'todoist_project', 'max-project')
    calls = []

    async def post(self, url, **kwargs):
        calls.append(kwargs)
        return httpx.Response(200, json={'id':'approved-plan','url':'https://app.todoist.com/app/task/approved-plan'}, request=httpx.Request('POST',url))

    monkeypatch.setattr(httpx.AsyncClient, 'post', post)
    plan = {'schedule_id':'test-schedule','alternative_index':0,'schedule':{'date':'2026-12-12','alternatives':[{'activities':[{'title':'Read chapter','start':'2026-12-12T09:00:00-05:00','end':'2026-12-12T09:45:00-05:00','todoist_url':'https://app.todoist.com/app/task/source'}]}]}}
    with app.state.sessions() as session:
        first = asyncio.run(publish_approved_plan(session, plan, app.state.settings))
        second = asyncio.run(publish_approved_plan(session, plan, app.state.settings))
    assert first == second
    assert len(calls) == 1
    assert calls[0]['json']['project_id'] == 'max-project'
    assert '[DAO_APPROVED_PLAN]' in calls[0]['json']['description']
    assert 'https://app.todoist.com/app/task/source' in calls[0]['json']['description']
    assert calls[0]['headers']['X-Request-Id']


def test_shared_add_and_edit_task_require_no_student_account(app, client, monkeypatch):
    object.__setattr__(app.state.settings, 'todoist_token', 'test-token')
    object.__setattr__(app.state.settings, 'todoist_project', 'max-project')
    writes = []

    async def post(self, url, **kwargs):
        writes.append(kwargs['json'])
        return httpx.Response(200, json={'id':'task-one','content':kwargs['json']['content']}, request=httpx.Request('POST',url))

    async def get(self, url, **kwargs):
        return httpx.Response(200, json={'id':'task-one','project_id':'max-project'}, request=httpx.Request('GET',url))

    monkeypatch.setattr(httpx.AsyncClient, 'post', post)
    monkeypatch.setattr(httpx.AsyncClient, 'get', get)
    assert client.post('/api/v1/todoist/tasks', json={'title':'New task'}).status_code == 201
    assert writes[-1] == {'content':'New task','project_id':'max-project'}
    assert client.patch('/api/v1/todoist/tasks/task-one', json={'title':'Changed task'}).status_code == 200
    assert writes[-1] == {'content':'Changed task'}
    assert client.post('/api/v1/todoist/tasks', json={'title':'  '}).status_code == 422
