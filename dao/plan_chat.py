import re
from datetime import date, datetime
from zoneinfo import ZoneInfo

from pydantic import Field

from .day_inputs import commitments, schedule_for
from .db import now
from .optimizer import optimize, schedule_diff
from .planning import choose_date, context_for, local_intent, validate_intent
from .schemas import DayRequest, Strict


class ChatPlanRequest(Strict):
    date: date
    schedule_id: str
    alternative_index: int = Field(default=0, ge=0, le=4)
    message: str = Field(min_length=1, max_length=1000)


SKIP = re.compile(r"^(?:please\s+)?(?:(?:i(?:['’]m| am)?\s+)?(?:not going to|won['’]t (?:go to|attend)|can['’]t make|(?:am )?skipping)|skip)\s+(.+)$",re.I)

class BuildingPreferences(Strict):
    preferred_study_locations: list[str] = Field(max_length=30)
    preferred_gym_locations: list[str] = Field(max_length=30)


def match_class(text, meetings, skipped, zone):
    text = re.sub(r'\s+(?:today|tomorrow)$','',text.casefold().strip())
    text = re.sub(r'^(?:my|the)\s+','',text)
    title, _, clock = text.partition(' at ')
    options = [m for m in meetings if m['kind']=='class' and m['id'] not in skipped and datetime.fromisoformat(m['start'])>now()]
    if title not in ('class','lecture'):
        options = [m for m in options if title and title in m['title'].casefold()]
    if clock:
        def clocks(meeting):
            start = datetime.fromisoformat(meeting['start']).astimezone(zone)
            return {start.strftime(fmt).lstrip('0').lower() for fmt in ('%I:%M%p','%I%p','%H:%M')}
        options = [m for m in options if clock.replace(' ','') in clocks(m)]
    if len(options)!=1:
        names = ', '.join(dict.fromkeys(m['title'] for m in options[:5]))
        raise ValueError('Which upcoming class should I leave out? Give its name or a time with AM/PM.' + (f' Matches: {names}.' if names else ''))
    return options[0]


def parse_changes(body, day, meetings, context, skipped):
    zone = ZoneInfo(day.timezone)
    choose_date(body.message,day.date,zone)
    message = re.sub(r'\bwork\s+out\b','workout',body.message.strip().rstrip('.!'),flags=re.I)
    clauses = re.split(r'\s*(?:[,;\n]|\band\b)\s*',message)
    removed, requests = [], []
    for clause in filter(None,clauses):
        skip = SKIP.fullmatch(clause)
        if skip:
            meeting = match_class(skip[1], meetings, skipped, zone)
            removed.append(meeting)
            skipped.add(meeting['id'])
        else:
            if re.search(r"\b(?:not|never|skip|remove|cancel|won['’]t|can['’]t|don['’]t)\b",clause,re.I):
                raise ValueError('Name an upcoming class to skip, or tell me what activity you want to fit in.')
            requests.append(re.sub(r'^\s*(?:move|shift|reschedule|change)\s+','',re.sub(r'\binstead\b','',clause,flags=re.I),flags=re.I))
    if not requests and not removed:
        raise ValueError('Tell me which class to skip or what activity to add.')
    if not requests:
        return removed,day.activities,[]
    intent = local_intent(' and '.join(requests),context)
    if intent.clarifications:
        question = intent.clarifications[0]
        if question.startswith('This request needs language-model interpretation'):
            question = 'Try a specific change, such as “Skip Physics” or “Workout after 5pm.”'
        raise ValueError(question)
    validate_intent(intent,context)
    goals = list(day.activities)
    for proposed in intent.activities:
        indices = [i for i, goal in enumerate(goals) if goal.kind==proposed.kind]
        if len(indices)>1:
            raise ValueError(f'There is more than one {proposed.kind} activity in this plan. Edit it in Day planner.')
        if indices:
            goal = goals[indices[0]]
            data = proposed.model_dump(exclude_unset=True)
            assumed = [a for a in intent.assumptions if a.startswith(proposed.title+' duration defaults')]
            if assumed:
                intent.assumptions.remove(assumed[0])
            updates = {'id':goal.id,'title':goal.title,'duration_minutes':goal.duration_minutes if assumed else proposed.duration_minutes,'facility_ids':proposed.facility_ids or goal.facility_ids,'required':True}
            goals[indices[0]] = type(goal).model_validate({**goal.model_dump(),**data,**updates})
        else:
            goals.append(proposed.model_copy(update={'id':'chat-'+proposed.id}))
    return removed,goals,intent.assumptions


async def chat_replan(session, student, body, travel):
    old = schedule_for(session,student,body.date,body.schedule_id,body.alternative_index)
    if not old.get('request'):
        raise ValueError('Generate a new plan before using chat')
    day = DayRequest.model_validate(old['request'])
    skipped = set(old.get('skipped_commitments',[]))
    previous = old['alternatives'][body.alternative_index]
    try:
        removed,goals,assumptions = parse_changes(body,day,commitments(session,student,day.date),context_for(session,student,day.date,None),skipped)
        request = DayRequest.model_validate({**day.model_dump(),'activities':goals,'alternatives':1})
        started = {item['id'] for item in previous['activities'] if datetime.fromisoformat(item['start'])<=now()}
        original = {goal.id:goal.model_dump() for goal in day.activities}
        if any(goal.id in started and goal.model_dump()!=original.get(goal.id) for goal in request.activities):
            raise ValueError('That activity has already started. Ask me to change an upcoming activity.')
    except ValueError as error:
        return {'status':'needs_clarification','message':str(error)}
    result = await optimize(session,student,request,travel,previous,skipped=sorted(skipped))
    if not result['alternatives']:
        detail = next((item.get('detail') or item['code'].replace('_',' ') for item in result['explanations']),None)
        return {'status':result['status'],'message':f'No revised plan fits: {detail or "check the day’s constraints"}. Your plan was not changed.'}
    changes = schedule_diff(previous,result['alternatives'][0])
    titles = ', '.join(m['title'] for m in removed)
    message = f'Left out {titles} for this day only. The calendar entry is unchanged.' if removed else 'Updated the draft. Your saved plan is unchanged.'
    if not changes:
        message = 'The current plan already fits that request.'
    return {'status':'feasible','message':message,'assumptions':assumptions,'schedule':{**result,'differences':changes}}
