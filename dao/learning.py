import csv
import hashlib
import json
from pathlib import Path
from uuid import uuid4

from sqlalchemy import select, update

from .db import Artifact, Feedback, Student, stamp
from .schemas import Preferences

POSITIVE={'accepted','selected_alternative','completed'}


def apply_feedback(session,student,feedback):
    prefs=Preferences.model_validate(student.preferences)
    weights=dict(prefs.category_weights)
    score=1 if feedback.signal in POSITIVE else -1 if feedback.signal=='rejected' else -.2
    weights[feedback.category]=round(max(-2,min(2,.9*weights.get(feedback.category,0)+.2*score)),5)
    prefs.category_weights=weights
    student.preferences=prefs.model_dump(mode='json')
    student.updated_at=stamp()
    row=Feedback(student_id=student.id,signal=feedback.signal,category=feedback.category,consent=feedback.consent)
    session.add(row)
    session.commit()
    return {'id':row.id,'category_weights':weights}


def training_examples(session):
    rows=session.execute(select(Feedback,Student).join(Student,Student.id==Feedback.student_id).where(Feedback.consent==True).order_by(Feedback.created_at,Feedback.id)).all()
    return [{'instruction':f'For a student interested in {feedback.category.replace("_"," ")}, should a campus activity in this category be recommended?', 'response':'Recommend' if feedback.signal in POSITIVE else 'Do not recommend', 'category':feedback.category,'label':int(feedback.signal in POSITIVE)} for feedback,student in rows if student.preferences.get('external_training_consent') and feedback.signal!='rescheduled']


def evaluate_preferences(examples):
    if len(examples)<10:
        return {'status':'insufficient_data','examples':len(examples),'minimum':10}
    split=max(1,int(len(examples)*.8))
    counts={}
    for item in examples[:split]:
        a,b=counts.get(item['category'],(1,1))
        counts[item['category']]=(a+item['label'],b+1-item['label'])
    errors=[]
    correct=0
    for item in examples[split:]:
        a,b=counts.get(item['category'],(1,1))
        probability=a/(a+b)
        errors.append((probability-item['label'])**2)
        correct+=int((probability>=.5)==bool(item['label']))
    return {'status':'evaluated','algorithm':'category_beta_baseline','brier_score':sum(errors)/len(errors),'accuracy':correct/len(errors),'train_rows':split,'test_rows':len(errors),'split':'temporal_80_20','external_model_evaluated':False}


class PreferenceTrainer:
    def __init__(self,settings,sessions,client=None):
        self.settings,self.sessions,self.client=settings,sessions,client

    def enqueue(self,session,authorize_external=False):
        examples=training_examples(session)
        evaluation=evaluate_preferences(examples)
        if not examples:
            return {'state':'insufficient_data','reason':'No consented feedback and profile opt-in'}
        ident=str(uuid4())
        directory=Path(self.settings.artifact_dir)
        directory.mkdir(parents=True,exist_ok=True)
        train_count=max(1,int(len(examples)*.8))
        train=examples[:train_count]
        path=directory/f'preferences-{ident}.csv'
        with path.open('w',newline='') as file:
            writer=csv.DictWriter(file,fieldnames=['instruction','response'])
            writer.writeheader()
            writer.writerows({key:item[key] for key in writer.fieldnames} for item in train)
        external=authorize_external and self.settings.external_training_enabled and bool(self.settings.adaption_key or self.client)
        payload={'version':ident,'path':str(path),'examples':len(examples),'train_rows':len(train),'held_out_rows':len(examples)-len(train),'evaluation':evaluation,'provenance':{'signals':'explicitly_consented_category_feedback','contains_student_identifiers':False,'dataset_hash':hashlib.sha256(path.read_bytes()).hexdigest()},'external_authorized':external,'provider':'adaption' if external else 'local','stage':'upload' if external else 'complete'}
        row=Artifact(id=ident,kind='preference_training',state='queued' if external else 'exported',payload=payload)
        session.add(row)
        session.commit()
        return {'id':ident,'state':row.state,**payload}

    def tick(self):
        from adaption import Adaption
        client=self.client or (Adaption(api_key=self.settings.adaption_key,timeout=20,max_retries=0) if self.settings.adaption_key else None)
        if not client:
            return
        with self.sessions() as session:
            jobs=session.scalars(select(Artifact).where(Artifact.kind=='preference_training',Artifact.state.in_(['queued','waiting']))).all()
            for job in jobs:
                claim=session.execute(update(Artifact).where(Artifact.id==job.id,Artifact.state.in_(['queued','waiting'])).values(state='processing')).rowcount
                session.commit()
                if not claim:
                    continue
                p=dict(job.payload)
                try:
                    stage=p['stage']
                    if stage=='upload':
                        if not self.settings.external_training_enabled:
                            job.state='disabled'
                            session.commit()
                            continue
                        import io
                        current=training_examples(session)
                        current_train=current[:max(1,int(len(current)*.8))]
                        buffer=io.StringIO(newline='')
                        writer=csv.DictWriter(buffer,fieldnames=['instruction','response'])
                        writer.writeheader()
                        writer.writerows({key:item[key] for key in writer.fieldnames} for item in current_train)
                        if hashlib.sha256(buffer.getvalue().encode()).hexdigest()!=p['provenance']['dataset_hash']:
                            job.state='consent_or_data_changed'
                            session.commit()
                            continue
                        dataset=client.datasets.upload_file(p['path'],name='DAO minimized preference feedback',processing_mode='raw',column_mapping={'prompt':'instruction','completion':'response'})
                        p.update(dataset_id=dataset.dataset_id,stage='import')
                    elif stage=='import':
                        status=client.datasets.get_status(p['dataset_id'])
                        if status.status=='failed':
                            raise ValueError('Adaption dataset import failed')
                        if status.row_count is not None:
                            estimate=client.datasets.adapt(p['dataset_id'],column_mapping={'prompt':'instruction','completion':'response'},job_specification={'max_rows':p['train_rows']},estimate=True)
                            p['estimated_credits']=estimate.estimated_credits_consumed
                            p['stage']='awaiting_cost_authorization'
                    elif stage=='adapt':
                        run=client.datasets.adapt(p['dataset_id'],column_mapping={'prompt':'instruction','completion':'response'},job_specification={'max_rows':p['train_rows']})
                        p.update(adaptation_run_id=run.run_id,stage='adapting')
                    elif stage=='adapting':
                        status=client.datasets.get_status(p['dataset_id'])
                        if status.status=='failed':
                            raise ValueError('Adaption adaptation failed')
                        if status.status=='succeeded':
                            p['stage']='train'
                    elif stage=='train':
                        run=client.autoscientist.create(dataset_id=p['dataset_id'],idempotency_key=job.id,augmentation_domain_rows=0,augmentation_general_rows=0,max_iterations=1)
                        p.update(experiment_id=run.id,stage='training')
                    elif stage=='training':
                        run=client.autoscientist.get(p['experiment_id'])
                        p['provider_status']=run.status
                        if run.status in ('failed','cancelled'):
                            raise ValueError('Adaption training failed or cancelled')
                        if run.status=='succeeded':
                            p.update(stage='complete',best_win_rate=run.best_win_rate,download_available=run.download_available,external_evaluation_required=True)
                    job.state='succeeded' if p['stage']=='complete' else 'awaiting_authorization' if p['stage']=='awaiting_cost_authorization' else 'waiting'
                except Exception as error:
                    job.state='needs_reconciliation' if stage in ('upload','adapt','train') else 'failed'
                    p['error']=type(error).__name__+': provider operation failed; no automatic resubmission'
                job.payload=p
                session.commit()

    def authorize_cost(self,session,job_id):
        job=session.get(Artifact,job_id)
        if not job or job.kind!='preference_training' or job.state!='awaiting_authorization':
            raise ValueError('Training job is not awaiting cost authorization')
        if not self.settings.external_training_enabled:
            raise ValueError('External training is disabled')
        # Write with a compare-and-swap on the state that was just checked. A
        # plain ORM write would let two overlapping approvals both pass the
        # check; if a worker ran the paid `adapt` stage in between, the late
        # write would reset the stage and the paid run would happen twice
        # (TLA+ counterexample: spec/tla/TrainingJobPreFix.cfg).
        payload={**job.payload,'stage':'adapt','cost_authorized_at':stamp()}
        claimed=session.execute(update(Artifact).where(Artifact.id==job.id,Artifact.state=='awaiting_authorization').values(state='waiting',payload=payload).execution_options(synchronize_session=False)).rowcount
        session.commit()
        if not claimed:
            raise ValueError('Training job is not awaiting cost authorization')
        session.refresh(job)
        return {'id':job.id,'state':job.state,'estimated_credits':job.payload.get('estimated_credits')}
