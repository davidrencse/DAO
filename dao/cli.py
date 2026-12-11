import argparse
import asyncio
import json
from datetime import datetime, time
from zoneinfo import ZoneInfo

from .api import create_app
from .catalog import NYU, facility_id, seed
from .config import Settings
from .db import Student
from .forecast import train_baseline
from .imports import import_classes
from .schemas import ClassImport, DayRequest, Preferences
from .optimizer import optimize


async def run(command):
    settings=Settings.from_env()
    app=create_app(settings)
    sessions=app.state.sessions
    with sessions() as session:
        seed(session)
    if command=='sync':
        print(json.dumps(await app.state.ingestion.sync(),indent=2))
        return
    with sessions() as session:
        trained=train_baseline(session,settings.artifact_dir)
    if command=='train-development':
        print(json.dumps(trained,indent=2))
        return
    sources=[]
    for source in ('nyu-library-hours','nyu-recreation-hours','nyu-library-events'):
        sources.extend(await app.state.ingestion.sync(source))
    day=datetime.now(ZoneInfo('America/New_York')).date()
    with sessions() as session:
        student=session.get(Student,'local-demo') or Student(id='local-demo',university_id=NYU,preferences=Preferences().model_dump(mode='json'))
        session.add(student)
        session.commit()
        start=datetime.combine(day,time(10),ZoneInfo('America/New_York'))
        end=datetime.combine(day,time(11),ZoneInfo('America/New_York'))
        imported=import_classes(session,student,ClassImport(format='json',content=json.dumps([{'external_id':'demo-class','title':'Development example class','start':start.isoformat(),'end':end.isoformat(),'facility_id':facility_id('bobst')}])) )
        schedule=await optimize(session,student,DayRequest(date=day,allow_estimated_travel=True),app.state.maps)
        from .events import discover
        events=discover(session,student.university_id)
        output={'sources':sources,'class_import':imported,'event_count':len(events),'model':trained['training_provenance'],'schedule':schedule}
        print(json.dumps(output,indent=2))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('command',choices=['sync','demo','train-development'])
    args=parser.parse_args()
    asyncio.run(run(args.command))


if __name__=='__main__':
    main()
