#!/usr/bin/env python3
"""End-to-end smoke test of a running DAO backend over real HTTP.

Exercises every API group the way the web planner does: campus knowledge,
operations, predictions, geography, events, students and preferences,
commitments and tasks, day scheduling (with its feasibility invariants),
daily plans and calendar export, closure simulation and replanning,
feedback, study rooms, and the administration endpoints. Each step reports
``ok`` or ``FAIL`` with the reason; the exit code is non-zero on any failure.

Usage (backend already running, campus hours already synced)::

    .venv/bin/python scripts/smoke_test.py --base-url http://127.0.0.1:8010

Pass ``--api-key`` / ``--admin-key`` when the service enforces them. The
script never authorizes paid training, never sends a reservation to a
provider and never calls external language models.
"""

from __future__ import annotations

import argparse
import sys
import traceback
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx

CAMPUS_ZONE = ZoneInfo('America/New_York')


class Smoke:
    def __init__(self, base_url: str, api_key: str, admin_key: str):
        headers = {'X-API-Key': api_key} if api_key else {}
        if admin_key:
            headers['X-Admin-Key'] = admin_key
        self.http = httpx.Client(base_url=base_url.rstrip('/'), headers=headers, timeout=60)
        self.failures = 0
        self.passed = 0

    def step(self, name, check):
        try:
            detail = check()
        except Exception as error:  # report every failure, keep going
            self.failures += 1
            print(f'  FAIL  {name}: {type(error).__name__}: {error}')
            if not isinstance(error, AssertionError):
                traceback.print_exc(limit=1)
            return None
        self.passed += 1
        print(f'  ok    {name}' + (f' ({detail})' if isinstance(detail, str) else ''))
        return detail

    def get(self, path, **kwargs):
        response = self.http.get('/api/v1' + path, **kwargs)
        assert response.status_code == 200, f'GET {path} -> {response.status_code} {response.text[:200]}'
        return response

    def send(self, method, path, expected=200, **kwargs):
        response = self.http.request(method, '/api/v1' + path, **kwargs)
        assert response.status_code == expected, f'{method} {path} -> {response.status_code} {response.text[:300]}'
        return response.json() if response.headers.get('content-type', '').startswith('application/json') else response


def assert_schedule_invariants(alternative):
    """The guarantees the optimizer promises for every alternative."""
    items = sorted(alternative['activities'], key=lambda item: item['start'])
    for item in items:
        assert item['start'] < item['end'], f'empty activity {item["id"]}'
        start = datetime.fromisoformat(item['start'])
        assert start.minute % 15 == 0, f'{item["id"]} is off the 15-minute grid'
    for left, right in zip(items, items[1:]):
        assert left['end'] <= right['start'], f'{left["id"]} overlaps {right["id"]}'
    for left, right, leg in zip(items, items[1:], alternative.get('travel', [])):
        gap = (datetime.fromisoformat(right['start']) - datetime.fromisoformat(left['end'])).total_seconds()
        assert gap >= leg['duration_seconds'] + leg['buffer_minutes'] * 60, f'not enough travel time before {right["id"]}'


def run(smoke: Smoke, day: date) -> None:
    s = smoke
    print(f'DAO backend smoke test against {s.http.base_url} for {day}')

    s.step('health', lambda: s.http.get('/health').raise_for_status() and None)
    s.step('universities and campuses', lambda: f'{len(s.get("/universities").json())} universities, {len(s.get("/campuses").json())} campuses')
    facilities = s.step('facilities', lambda: s.get('/facilities').json())
    if not facilities:
        return
    by_name = {f['name']: f['id'] for f in facilities}
    bobst = next(i for n, i in by_name.items() if 'Bobst' in n)
    gym = next(i for n, i in by_name.items() if '404' in n)
    paulson = next(i for n, i in by_name.items() if 'Paulson' in n)

    def hours():
        data = s.get(f'/facilities/{bobst}/hours', params={'day': str(day)}).json()
        assert data['status'] == 'known', f'Bobst hours are {data["status"]}; run `python -m dao.cli sync`'
        return f'{len(data["intervals"])} interval(s), {data["provenance"][0]["source_url"]}'
    s.step('facility hours (live, with provenance)', hours)
    s.step('facility status', lambda: s.get(f'/facilities/{bobst}/status').json()['facility_id'] == bobst and None)

    def forecast():
        data = s.get(f'/facilities/{bobst}/forecasts').json()
        if data['status'] != 'unknown':
            assert data['lower'] <= data['mean'] <= data['upper'], data
        return f'status={data["status"]}'
    s.step('occupancy forecast', forecast)
    s.step('peak hours', lambda: f'{len(s.get(f"/facilities/{bobst}/peak-hours", params={"day": str(day)}).json()["hourly"])} hourly values')

    def travel():
        data = s.send('POST', '/travel-times', json={'origin_id': bobst, 'destination_id': paulson, 'mode': 'WALK'})
        return f'status={data.get("status")}'
    s.step('travel time', travel)
    s.step('events', lambda: f'{len(s.get("/events").json())} events')

    created = s.step('create student', lambda: s.send('POST', '/students', expected=201, json={}))
    if not created:
        return
    root = f'/students/{created["id"]}'
    auth = {'X-Student-Token': created['access_token']}

    s.step('reject a missing student token', lambda: s.send('GET', root + '/preferences', expected=403) and None)

    def preferences():
        prefs = s.get(root + '/preferences', headers=auth).json()
        s.send('PUT', root + '/preferences', headers=auth, json=prefs)
    s.step('read and write preferences', preferences)

    def commitments():
        start = datetime.combine(day, datetime.min.time(), CAMPUS_ZONE).replace(hour=10)
        item = {'external_id': 'smoke-lecture', 'title': 'Smoke-test lecture', 'kind': 'class',
                'start': start.isoformat(), 'end': (start + timedelta(hours=1)).isoformat(), 'facility_id': bobst}
        for _ in range(2):  # idempotent import
            assert s.send('POST', root + '/commitments/import', headers=auth, json={'mode': 'commit', 'format': 'json', 'items': [item]})['imported'] == 1
        assert len(s.get(root + '/commitments', headers=auth).json()) == 1
        return 'idempotent re-import'
    s.step('import commitments', commitments)

    task = s.step('create task', lambda: s.send('POST', root + '/tasks', expected=201, headers=auth, json={'title': 'Smoke-test problem set', 'estimated_minutes': 45, 'due_on': str(day)}))

    def schedule():
        body = {'date': str(day), 'allow_estimated_travel': True, 'alternatives': 3,
                'activities': [{'id': 'study', 'title': 'Study', 'kind': 'study', 'duration_minutes': 60, 'facility_ids': [bobst], 'required': True},
                               {'id': 'gym', 'title': 'Workout', 'kind': 'gym', 'duration_minutes': 45, 'facility_ids': [gym, paulson], 'required': True}]}
        if task:
            body['task_ids'] = [task['id']]
        data = s.send('POST', root + '/schedules/day', headers=auth, json=body)
        assert data['status'] == 'feasible', data.get('explanations')
        for alternative in data['alternatives']:
            assert_schedule_invariants(alternative)
            fixed = [a for a in alternative['activities'] if a['fixed']]
            assert len(fixed) == 1, 'the lecture must appear exactly once'
        return data
    plan = s.step('optimize a day (feasibility invariants)', schedule)

    s.step('quick plan', lambda: f'status={s.send("POST", root + "/schedules/quick-plan", headers=auth, json={"date": str(day)})["status"]}')

    if plan:
        def daily_plan():
            path = root + f'/daily-plans/{day}'
            s.send('PUT', path, headers=auth, json={'schedule_id': plan['id'], 'alternative_index': 0})
            assert s.get(path, headers=auth).json()['alternative_index'] == 0
            ics = s.get(path + '/calendar.ics', headers=auth)
            assert ics.text.startswith('BEGIN:VCALENDAR'), ics.text[:80]
            return f'{ics.text.count("BEGIN:VEVENT")} calendar events'
        s.step('save daily plan and export iCalendar', daily_plan)
        s.step('simulate a closure', lambda: f'status={s.send("POST", root + "/schedules/simulate-closure", headers=auth, json={"date": str(day), "schedule_id": plan["id"]}).get("status")}')

        def replan():
            body = {'date': str(day), 'allow_estimated_travel': True,
                    'activities': [{'id': 'study', 'title': 'Study', 'kind': 'study', 'duration_minutes': 60, 'facility_ids': [bobst], 'required': True}]}
            data = s.send('POST', root + '/schedules/replan', headers=auth, json={'day': body, 'previous_schedule_id': plan['id'], 'reasons': ['student_change']})
            assert data['status'] in ('feasible', 'infeasible'), data
            return f'status={data["status"]}, {len(data.get("differences", []))} change(s)'
        s.step('replan', replan)

    s.step('record feedback', lambda: s.send('POST', root + '/feedback', headers=auth, json={'signal': 'accepted', 'category': 'study', 'consent': False}) and None)

    def rooms():
        start = datetime.combine(day, datetime.min.time(), CAMPUS_ZONE).replace(hour=14)
        data = s.get('/study-rooms/availability', params={'facility_id': bobst, 'start': start.isoformat(), 'end': (start + timedelta(hours=1)).isoformat(), 'attendees': 1}).json()
        assert data['status'] in ('available', 'unavailable', 'unknown'), data
        return f'status={data["status"]} ({data.get("reason") or "measured"})'
    s.step('study-room availability (read-only)', rooms)

    s.step('source health', lambda: ', '.join(f'{x["id"]}={x["state"]}' for x in s.get('/sources/health').json()))
    s.step('model evaluation', lambda: s.get('/models/evaluation').json() and None)
    s.step('integration status', lambda: s.get('/integrations/status').json() and None)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--base-url', default='http://127.0.0.1:8010')
    parser.add_argument('--api-key', default='')
    parser.add_argument('--admin-key', default='')
    parser.add_argument('--date', type=date.fromisoformat, default=None, help='planning day (default: tomorrow in New York)')
    args = parser.parse_args()
    day = args.date or (datetime.now(CAMPUS_ZONE) + timedelta(days=1)).date()
    smoke = Smoke(args.base_url, args.api_key, args.admin_key)
    run(smoke, day)
    print(f'{smoke.passed} passed, {smoke.failures} failed')
    return 1 if smoke.failures else 0


if __name__ == '__main__':
    sys.exit(main())
