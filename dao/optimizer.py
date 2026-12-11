import math
from datetime import datetime, time, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo

from ortools.sat.python import cp_model
from sqlalchemy import select

from .day_inputs import plan_inputs_revision, student_task
from .db import Artifact, Commitment, Entity, Record, Reservation
from .events import discover, event_time
from .forecast import forecast
from .schemas import ActivityRequest, Preferences
from .temporal import expand_meeting, hours_for_day, utc


def infeasible(reasons, status='infeasible'):
    return {'status':status, 'alternatives':[], 'explanations':reasons}


def task_activities(session, student, request, zone):
    activities, tasks = [], {}
    for ident in request.task_ids:
        item = student_task(session,student,ident).payload
        duration = item['estimated_minutes'] or request.default_task_minutes
        if item['status']!='open' or not item.get('available',True) or not duration:
            raise ValueError('Selected tasks must be open, available, and have an effort estimate')
        due = datetime.fromisoformat(item['due_at']).astimezone(zone).date() if item.get('due_at') else item.get('due_on')
        urgent = bool(due and str(due)<=str(request.date))
        activity = ActivityRequest(id='task:'+ident,title=item['title'],kind='study',duration_minutes=duration,priority=min(100,item['priority']+10*urgent))
        tasks[activity.id] = (ident,item)
        activities.append(activity)
    if set(tasks).intersection(a.id for a in request.activities):
        raise ValueError('An activity ID conflicts with a selected task')
    return activities,tasks


def save_schedule(session, student, request, alternatives, explanations, facilities, revision, *, preview=False, skipped=()):
    ident = str(uuid4())
    result = {'id':ident,'student_id':student.id,'date':str(request.date),'status':'feasible','alternatives':alternatives,'explanations':explanations,'task_ids':request.task_ids,'request':request.model_dump(mode='json'),'input_facility_ids':facilities,'input_revision':revision}
    if skipped:
        result['skipped_commitments'] = list(skipped)
    if not preview:
        session.add(Artifact(id=ident,kind='schedule',state='ready',payload=result))
        session.commit()
    return result


async def optimize(session, student, request, travel, previous=None, *, closure=None, skipped=()):
    zone = ZoneInfo(request.timezone)
    base = datetime.combine(request.date, time.min, zone).astimezone(timezone.utc)
    def minute(value):
        return math.ceil((utc(value)-base).total_seconds()/60)
    first = minute(datetime.combine(request.date, time(request.day_start), zone))
    current_time = datetime.now(timezone.utc)
    if request.date == current_time.astimezone(zone).date():
        first = max(first, minute(current_time))
    end_day = datetime.combine(request.date, time.min, zone)+timedelta(days=1) if request.day_end==24 else datetime.combine(request.date, time(request.day_end), zone)
    last = minute(end_day)
    prefs = Preferences.model_validate(student.preferences)
    fixed = [meeting for row in session.scalars(select(Commitment).where(Commitment.student_id==student.id)) for meeting in expand_meeting(row.payload, request.date, request.timezone)]
    fixed = [meeting for meeting in fixed if meeting['kind']!='class' or meeting['id'] not in skipped]
    reservations = session.scalars(select(Reservation).where(Reservation.student_id==student.id, Reservation.state=='confirmed')).all()
    for reservation in reservations:
        p = reservation.payload
        start, end = event_time(p['start']), event_time(p['end'])
        if start.astimezone(zone).date()==request.date:
            fixed.append({'id':reservation.id,'title':'Confirmed study room','kind':'study','start':p['start'],'end':p['end'],'facility_id':p['facility_id'],'fixed':True,'reservation_id':reservation.id})
    started = [a for a in (previous or {}).get('activities',[]) if not a['fixed'] and event_time(a['start'])<=current_time]
    history = [a for a in started if event_time(a['end'])<=current_time]
    fixed += [a for a in started if event_time(a['end'])>current_time]
    started_ids = {a['id'] for a in started}
    if len(fixed)>40:
        raise ValueError('More than 40 fixed commitments in one day requires review')
    fixed.sort(key=lambda item:event_time(item['start']))
    for before, after in zip(fixed, fixed[1:]):
        if event_time(before['end'])>event_time(after['start']):
            return infeasible([{'code':'fixed_overlap','activities':[before['id'],after['id']]}])
    unresolved = [f['id'] for f in fixed if not f.get('facility_id')]
    if unresolved:
        return infeasible([{'code':'unknown_fixed_location','activities':unresolved,'detail':'Resolve class locations to validate travel'}], 'unknown')
    facilities = {e.id:e for e in session.scalars(select(Entity).where(Entity.university_id==student.university_id))}
    if any(f['facility_id'] not in facilities for f in fixed):
        return infeasible([{'code':'unknown_fixed_facility'}], 'unknown')
    task_requests,tasks = task_activities(session,student,request,zone)
    activities = [a for a in [*request.activities,*task_requests] if a.id not in started_ids]
    if not activities and not started and request.use_default_activities:
        libraries = [e.id for e in facilities.values() if e.kind=='library']
        gyms = [e.id for e in facilities.values() if e.kind=='gym']
        activities = [ActivityRequest(id='study',title='Focused study',kind='study',duration_minutes=prefs.study_minutes,facility_ids=prefs.preferred_study_locations or libraries,priority=10), ActivityRequest(id='workout',title='Workout',kind='gym',duration_minutes=60,facility_ids=prefs.preferred_gym_locations or gyms)]
    events = {e['id']:e for e in discover(session,student.university_id,request.date)}
    previous_items = {a['id']:a for a in (previous or {}).get('activities', [])}
    nodes, unavailable = [], []
    for item in fixed:
        start, end = minute(event_time(item['start'])), minute(event_time(item['end']))
        nodes.append({'item':item,'duration':end-start,'options':[(start,item['facility_id'],0)],'required':True,'fixed':True})
    fixed_reservations = {f.get('reservation_id') for f in fixed}
    for activity in activities:
        if activity.reservation_id in fixed_reservations and activity.reservation_id is not None:
            continue
        reason = None
        options = []
        if activity.requires_reservation or activity.reservation_id:
            reason = 'confirmed_reservation_required'
        if not set(activity.eligibility)<=set(prefs.eligibility):
            reason = 'eligibility_unmet'
        targets = activity.facility_ids
        if not targets:
            kinds = {'study':'library','gym':'gym','meal':'dining','lab':'laboratory'}
            targets = [e.id for e in facilities.values() if e.kind in ('library','gym','dining') ] if activity.kind=='break' else [e.id for e in facilities.values() if e.kind==kinds.get(activity.kind)]
        event = events.get(activity.event_id) if activity.event_id else None
        if activity.kind=='event':
            if not event or event['status']=='cancelled' or event['information_status']=='stale':
                reason = 'event_unavailable'
            elif not set(event.get('eligibility', []))<=set(prefs.eligibility):
                reason = 'event_eligibility_unmet'
            elif event.get('registration_required') is not False:
                reason = 'event_registration_requirement_unresolved'
            elif not event.get('facility_id'):
                reason = 'event_location_unknown'
            elif event.get('application_deadline') and event_time(event['application_deadline'])<datetime.now(timezone.utc):
                reason = 'event_application_closed'
            else:
                targets = [event['facility_id']]
                if minute(event_time(event['end']))-minute(event_time(event['start']))!=activity.duration_minutes:
                    reason = 'event_duration_mismatch'
        earliest = max(first, minute(activity.earliest)) if activity.earliest else first
        latest = min(last, minute(activity.latest)) if activity.latest else last
        if activity.deadline:
            latest = min(latest,minute(activity.deadline))
        if not reason:
            for facility_id in targets:
                facility = facilities.get(facility_id)
                if not facility:
                    continue
                if facility.details.get('reservation_required'):
                    continue
                hours = hours_for_day(session,facility,request.date)
                if hours['status']!='known':
                    continue
                starts = [minute(event_time(event['start']))] if event else range(math.ceil(earliest/15)*15,latest-activity.duration_minutes+1,15)
                for start in starts:
                    end = start+activity.duration_minutes
                    if start<earliest or end>latest:
                        continue
                    a,b = base+timedelta(minutes=start),base+timedelta(minutes=end)
                    if closure and facility_id==closure[0] and a<closure[2] and b>closure[1]:
                        continue
                    if not any(event_time(i['start'])<=a and b<=event_time(i['end']) for i in hours['intervals']):
                        continue
                    prediction = forecast(session,facility,a)
                    congestion = prediction['mean'] if prediction['status']!='unknown' and (prediction['status']!='simulated' or request.allow_simulated_forecasts) else None
                    penalty = int((congestion or 0)*100)
                    if congestion is not None and congestion>prefs.congestion_tolerance:
                        penalty += 100
                    preferred = {'study':prefs.preferred_study_locations,'gym':prefs.preferred_gym_locations}.get(activity.kind,[])
                    utility = activity.priority*1000-penalty+(120 if facility_id in preferred else 0)
                    if activity.id in tasks:
                        _, task = tasks[activity.id]
                        if task.get('due_at') and b>datetime.fromisoformat(task['due_at']):
                            utility -= 200
                    hour = a.astimezone(zone).hour
                    utility += 100 if activity.kind=='gym' and hour in prefs.workout_hours else 0
                    utility += 100 if activity.kind=='meal' and hour in prefs.meal_hours else 0
                    utility += int(100*prefs.academic_priority) if activity.kind=='study' else 0
                    if activity.id in previous_items:
                        old = previous_items[activity.id]
                        utility -= abs(start-minute(event_time(old['start'])))*5
                        utility -= 300 if old.get('facility_id')!=facility_id else 0
                    options.append((start,facility_id,utility))
        if not options:
            detail = {'code':reason or 'no_known_open_slot','activity_id':activity.id,'required':activity.required}
            unavailable.append(detail)
            if activity.required:
                return infeasible([detail])
            continue
        nodes.append({'item':activity.model_dump(mode='json'),'duration':activity.duration_minutes,'options':options,'required':activity.required,'fixed':False})
    if not nodes:
        if not activities and (not request.use_default_activities or started):
            alternative = {'activities':history,'travel':[],'objective_score':0,'solver_status':'NO_ACTIVITIES_REQUESTED','explanation':{'objective':'No remaining activities','grid_minutes':15,'travel_assumptions':[],'omitted_activities':[],'unavailable':[]}}
            revision = plan_inputs_revision(session,student,request.date,request.task_ids,[])
            return save_schedule(session,student,request,[alternative],[],[],revision,preview=closure is not None,skipped=skipped)
        return infeasible(unavailable or [{'code':'no_activities_available'}], 'unknown')
    location_ids = sorted({option[1] for node in nodes for option in node['options']} | ({request.origin_facility_id} if request.origin_facility_id else set()))
    if any(location not in facilities for location in location_ids):
        raise ValueError('Unknown origin facility')
    revision = plan_inputs_revision(session,student,request.date,request.task_ids,location_ids)
    location_index = {key:index for index,key in enumerate(location_ids)}
    routes, duration_table, distance_table = {}, [], []
    for origin in location_ids:
        for destination in location_ids:
            route = await travel.between(session,origin,destination,request.travel_mode,base+timedelta(minutes=first))
            routes[origin,destination] = route
            allowed = route['duration_seconds'] is not None and (route['status']!='estimated' or request.allow_estimated_travel)
            allowed = allowed and (request.travel_mode!='WALK' or route['distance_meters']<=prefs.max_walking_meters)
            duration_table.append(math.ceil(route['duration_seconds']/60) if allowed else 100000)
            distance_table.append(route.get('distance_meters') or 0)
    model = cp_model.CpModel()
    vars_list, intervals, scores = [], [], []
    for index,node in enumerate(nodes):
        lower = min(o[0] for o in node['options'])
        upper = max(o[0] for o in node['options'])
        present = model.NewBoolVar(f'present_{index}')
        start = model.NewIntVar(lower,upper,f'start_{index}')
        end = model.NewIntVar(lower+node['duration'],upper+node['duration'],f'end_{index}')
        loc = model.NewIntVar(0,len(location_ids)-1,f'location_{index}')
        utility = model.NewIntVar(-100000,200000,f'utility_{index}')
        table = [(a,location_index[b],c) for a,b,c in node['options']]
        model.AddAllowedAssignments([start,loc,utility], table)
        interval = model.NewOptionalIntervalVar(start,node['duration'],end,present,f'activity_{index}')
        if node['required']:
            model.Add(present==1)
        score = model.NewIntVar(-100000,200000,f'score_{index}')
        model.Add(score==utility).OnlyEnforceIf(present)
        model.Add(score==0).OnlyEnforceIf(present.Not())
        intervals.append(interval)
        scores.append(score)
        vars_list.append({'present':present,'start':start,'end':end,'loc':loc})
    model.AddNoOverlap(intervals)
    arcs, travel_costs, idle_costs = [], [], []
    empty = model.NewBoolVar('empty')
    arcs.append((0,0,empty))
    model.Add(sum(v['present'] for v in vars_list)==0).OnlyEnforceIf(empty)
    model.Add(sum(v['present'] for v in vars_list)>=1).OnlyEnforceIf(empty.Not())
    for i,v in enumerate(vars_list):
        index=i+1
        arcs.append((index,index,v['present'].Not()))
        entering=model.NewBoolVar(f'from_origin_{i}')
        leaving=model.NewBoolVar(f'to_end_{i}')
        arcs.extend([(0,index,entering),(index,0,leaving)])
        if request.origin_facility_id:
            origin_index=location_index[request.origin_facility_id]
            origin_travel=model.NewIntVar(0,100000,f'origin_travel_{i}')
            model.AddElement(v['loc'],duration_table[origin_index*len(location_ids):(origin_index+1)*len(location_ids)],origin_travel)
            model.Add(v['start']>=first+origin_travel+request.transition_buffer_minutes).OnlyEnforceIf(entering)
        for j,w in enumerate(vars_list):
            if i==j:
                continue
            arc=model.NewBoolVar(f'arc_{i}_{j}')
            arcs.append((index,j+1,arc))
            pair=model.NewIntVar(0,len(location_ids)**2-1,f'pair_{i}_{j}')
            model.Add(pair==v['loc']*len(location_ids)+w['loc'])
            duration=model.NewIntVar(0,100000,f'travel_{i}_{j}')
            model.AddElement(pair,duration_table,duration)
            model.Add(w['start']>=v['end']+duration+request.transition_buffer_minutes).OnlyEnforceIf(arc)
            cost=model.NewIntVar(0,100000,f'cost_{i}_{j}')
            model.Add(cost==duration).OnlyEnforceIf(arc)
            model.Add(cost==0).OnlyEnforceIf(arc.Not())
            travel_costs.append(cost)
            gap=model.NewIntVar(0,3000,f'idle_{i}_{j}')
            model.Add(gap==w['start']-v['end']-duration-request.transition_buffer_minutes).OnlyEnforceIf(arc)
            model.Add(gap==0).OnlyEnforceIf(arc.Not())
            idle_costs.append(gap)
    model.AddCircuit(arcs)
    model.Maximize(sum(scores)-sum(travel_costs)*8-sum(idle_costs))
    alternatives=[]
    status=cp_model.UNKNOWN
    for _ in range(request.alternatives*3):
        if len(alternatives)>=request.alternatives:
            break
        solver=cp_model.CpSolver()
        solver.parameters.num_search_workers=1
        solver.parameters.random_seed=2026
        solver.parameters.max_time_in_seconds=8
        status=solver.Solve(model)
        if status not in (cp_model.OPTIMAL,cp_model.FEASIBLE):
            break
        scheduled=[]
        differences=[]
        for node,v in zip(nodes,vars_list):
            active=solver.Value(v['present'])
            matches=[v['present'].Not()] if active else [v['present']]
            if not active:
                differences.extend(matches)
                continue
            start=solver.Value(v['start'])
            loc=solver.Value(v['loc'])
            equal_start=model.NewBoolVar(f'eq_start_{len(alternatives)}_{len(scheduled)}')
            equal_loc=model.NewBoolVar(f'eq_loc_{len(alternatives)}_{len(scheduled)}')
            model.AddAbsEquality((delta := model.NewIntVar(0, 3000, f'delta_{len(alternatives)}_{len(scheduled)}')), v['start'] - start)
            model.Add(delta < 30).OnlyEnforceIf(equal_start)
            model.Add(delta >= 30).OnlyEnforceIf(equal_start.Not())
            model.Add(v['loc']==loc).OnlyEnforceIf(equal_loc)
            model.Add(v['loc']!=loc).OnlyEnforceIf(equal_loc.Not())
            differences.extend([v['present'].Not(),equal_start.Not(),equal_loc.Not()])
            a=base+timedelta(minutes=start)
            b=a+timedelta(minutes=node['duration'])
            item=node['item']
            facility=facilities[location_ids[loc]]
            entry = {'id':item['id'],'title':item['title'],'kind':item['kind'],'start':item['start'] if node['fixed'] else a.isoformat(),'end':item['end'] if node['fixed'] else b.isoformat(),'facility_id':facility.id,'fixed':node['fixed'] and item['id'] not in started_ids,'reservation_id':item.get('reservation_id'),'forecast':None if node['fixed'] else forecast(session,facility,a)}
            if entry['forecast'] and entry['forecast']['status']=='simulated' and not request.allow_simulated_forecasts:
                entry['forecast'] = None
            if item['id'] in tasks:
                entry['task_id'], task = tasks[item['id']]
                if task.get('source') == 'todoist':
                    entry['todoist_url'] = 'https://app.todoist.com/app/task/' + str(task['external_id'])
                if not task['estimated_minutes']:
                    entry['estimated_minutes'] = node['duration']
                end = b.astimezone(zone)
                entry['late'] = end>datetime.fromisoformat(task['due_at']) if task.get('due_at') else bool(task.get('due_on') and str(end.date())>task['due_on'])
            elif item.get('task_id'):
                entry['task_id'] = item['task_id']
            scheduled.append(entry)
        scheduled.sort(key=lambda a:a['start'])
        legs=[]
        valid_travel=True
        for a,b in zip(scheduled,scheduled[1:]):
            route=routes[a['facility_id'],b['facility_id']]
            if request.travel_mode=='TRANSIT':
                route=await travel.between(session,a['facility_id'],b['facility_id'],request.travel_mode,event_time(a['end']))
                gap=(event_time(b['start'])-event_time(a['end'])).total_seconds()
                if route['duration_seconds'] is None or (route['status']=='estimated' and not request.allow_estimated_travel) or gap<route['duration_seconds']+request.transition_buffer_minutes*60:
                    valid_travel=False
            legs.append({'from_activity_id':a['id'],'to_activity_id':b['id'],**route,'buffer_minutes':request.transition_buffer_minutes})
        if not valid_travel:
            model.AddBoolOr(differences)
            continue
        scheduled = sorted([*history,*scheduled],key=lambda item:event_time(item['start']))
        alternatives.append({'activities':scheduled,'travel':legs,'objective_score':solver.ObjectiveValue(),'solver_status':solver.StatusName(status),'optimality_bound':solver.BestObjectiveBound(),'explanation':{'objective':'Activity priority and preferences minus congestion, travel, idle gaps, and replanning disruption','grid_minutes':15,'travel_assumptions':[leg['reason'] for leg in legs if leg.get('reason')],'omitted_activities':[a.id for a in activities if a.id not in {s['id'] for s in scheduled} and not a.reservation_id],'unavailable':unavailable}})
        model.AddBoolOr(differences)
    if not alternatives and status==cp_model.UNKNOWN:
        return infeasible([{'code':'solver_timeout','detail':'Planner could not determine feasibility within its time limit'}]+unavailable,'unknown')
    if not alternatives:
        return infeasible([{'code':'no_feasible_route_or_schedule','detail':'Known opening slots, travel constraints, fixed commitments, or required activities conflict; unknown routes are disallowed'}]+unavailable)
    return save_schedule(session,student,request,alternatives,unavailable,location_ids,revision,preview=closure is not None,skipped=skipped)


def schedule_diff(previous,current):
    before={a['id']:a for a in previous.get('activities',[])}
    after={a['id']:a for a in current.get('activities',[])}
    changes=[]
    for key in sorted(before.keys()|after.keys()):
        a,b=before.get(key),after.get(key)
        if a is None or b is None or any(a.get(k)!=b.get(k) for k in ('start','end','facility_id')):
            changes.append({'activity_id':key,'change':'added' if a is None else 'removed' if b is None else 'moved','before':a,'after':b})
    return changes
