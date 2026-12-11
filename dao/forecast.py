import hashlib
import json
import math
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
from sqlalchemy import select

from .db import Artifact, Entity, Record, now, stamp

FEATURES = ['hour_sin', 'hour_cos', 'weekday', 'exam_period', 'holiday', 'temperature_c', 'rain_mm', 'event_density', 'capacity']
TARGETS = ['gym_occupancy', 'library_occupancy', 'study_room_demand', 'dining_wait', 'pedestrian_congestion', 'shuttle_delay', 'equipment_demand', 'resource_availability']


def synthetic_data(seed=2026, days=56):
    rng = np.random.default_rng(seed)
    times = pd.date_range('2026-09-01', periods=days*24, freq='h', tz='America/New_York')
    frame = pd.DataFrame({'timestamp': times, 'hour': times.hour, 'weekday': times.day_of_week})
    frame['hour_sin'] = np.sin(2*np.pi*frame.hour/24)
    frame['hour_cos'] = np.cos(2*np.pi*frame.hour/24)
    frame['exam_period'] = (frame.timestamp.dt.day_of_year % 28 > 23).astype(int)
    frame['holiday'] = 0
    frame['temperature_c'] = rng.normal(18, 6, len(frame))
    frame['rain_mm'] = rng.exponential(.5, len(frame))
    frame['event_density'] = rng.poisson(2, len(frame))
    frame['capacity'] = 100
    mean = .18 + .43*np.exp(-((frame.hour-18)/3)**2) + .23*np.exp(-((frame.hour-12)/3)**2) + .12*frame.exam_period - .08*(frame.weekday>=5)
    frame['occupancy_fraction'] = np.clip(mean+rng.normal(0,.08,len(frame)), .01, .99)
    frame['information_status'] = 'simulated'
    return frame


def train_baseline(session, directory, seed=2026):
    frame = synthetic_data(seed)
    train, test = frame.iloc[:-168], frame.iloc[-168:]
    groups = {}
    for (day, hour), part in train.groupby(['weekday', 'hour']):
        groups[f'{day}:{hour}'] = {'alpha': float(2+part.occupancy_fraction.sum()*8), 'beta': float(2+(1-part.occupancy_fraction).sum()*8)}
    predicted = np.array([groups[f'{row.weekday}:{row.hour}']['alpha'] / sum(groups[f'{row.weekday}:{row.hour}'].values()) for row in test.itertuples()])
    metrics = {'mae': float(np.mean(np.abs(predicted-test.occupancy_fraction))), 'rmse': float(np.sqrt(np.mean((predicted-test.occupancy_fraction)**2))), 'train_rows': len(train), 'test_rows': len(test), 'split': 'last_7_days_temporal_holdout', 'evaluation_data_status': 'simulated'}
    version = hashlib.sha256(json.dumps({'seed':seed,'groups':groups}, sort_keys=True).encode()).hexdigest()[:16]
    payload = {'version': version, 'algorithm': 'seasonal_beta_binomial', 'groups': groups, 'feature_schema': FEATURES, 'used_features': ['weekday', 'hour'], 'targets': TARGETS, 'training_provenance': {'generator': 'dao.synthetic.v1', 'seed':seed, 'information_status':'simulated', 'contains_real_occupancy':False}, 'metrics': metrics}
    Path(directory).mkdir(parents=True, exist_ok=True)
    path = Path(directory)/f'baseline-{version}.json'
    path.write_text(json.dumps(payload, sort_keys=True))
    frame.to_csv(Path(directory)/f'synthetic-{seed}.csv', index=False)
    ident = 'congestion:' + version
    row = session.get(Artifact, ident) or Artifact(id=ident, kind='congestion_model', state='ready', payload={})
    row.payload = {**payload, 'artifact_path':str(path)}
    session.add(row)
    session.commit()
    return {k:v for k,v in row.payload.items() if k != 'groups'}


def forecast(session, facility, at, target=None):
    target = target or {'gym':'gym_occupancy', 'library':'library_occupancy', 'dining':'dining_wait', 'laboratory':'equipment_demand'}.get(facility.kind, 'pedestrian_congestion')
    if target not in TARGETS:
        raise ValueError('Unsupported forecast target')
    model = session.scalar(select(Artifact).where(Artifact.kind=='congestion_model', Artifact.state=='ready').order_by(Artifact.created_at.desc()))
    base = {'facility_id': facility.id, 'at':at.isoformat(), 'target':target, 'status':'unknown', 'mean':None, 'lower':None, 'upper':None, 'unit':'fraction', 'model_version':None, 'observation_count':0}
    candidates = session.scalars(select(Artifact).where(Artifact.kind=='boosted_model', Artifact.state=='ready').order_by(Artifact.created_at.desc())).all()
    boosted = next((candidate for candidate in candidates if candidate.payload['facility_id']==facility.id), None)
    if boosted and boosted.payload['facility_id']==facility.id and target in ('gym_occupancy','library_occupancy'):
        import joblib
        local = at.astimezone(ZoneInfo(facility.timezone))
        features = pd.DataFrame([{'hour_sin':math.sin(2*math.pi*local.hour/24),'hour_cos':math.cos(2*math.pi*local.hour/24),'weekday':local.weekday()}])
        mean = float(np.clip(joblib.load(boosted.payload['artifact_path']).predict(features)[0],0,1))
        radius = boosted.payload['metrics']['absolute_residual_q95']
        return {**base,'mean':mean,'lower':max(0,mean-radius),'upper':min(1,mean+radius),'status':'predicted','model_version':boosted.payload['version'],'uncertainty':'Temporal holdout absolute-residual 95th percentile; empirical, not guaranteed coverage','training_provenance':boosted.payload['training_provenance']}
    if not model:
        return {**base, 'reason':'No trained occupancy model or verified historical observations'}
    local = at.astimezone(ZoneInfo(facility.timezone))
    group = model.payload['groups'][f'{local.weekday()}:{local.hour}']
    alpha, beta = group['alpha'], group['beta']
    observations = session.scalars(select(Record).where(Record.kind=='occupancy', Record.entity_id==facility.id)).all()
    count = 0
    for observation in observations:
        item = observation.payload
        observed = datetime.fromisoformat(item['observed_at'])
        age_hours = (at-observed).total_seconds()/3600
        if age_hours < 0 or age_hours > 24:
            continue
        weight = min(item['sample_size'], 10)*math.exp(-age_hours/3)
        alpha += item['occupancy_fraction']*weight
        beta += (1-item['occupancy_fraction'])*weight
        count += 1
    mean = alpha/(alpha+beta)
    deviation = math.sqrt(alpha*beta/((alpha+beta)**2*(alpha+beta+1)))
    lower, upper = max(0,mean-1.96*deviation), min(1,mean+1.96*deviation)
    scale = 30 if target=='dining_wait' else 15 if target=='shuttle_delay' else 1
    if target=='resource_availability':
        mean, lower, upper = 1-mean, 1-upper, 1-lower
    return {**base, 'mean':round(mean*scale,4), 'lower':round(lower*scale,4), 'upper':round(upper*scale,4), 'unit':'minutes' if scale>1 else 'fraction', 'status':'simulated', 'model_version':model.payload['version'], 'observation_count':count, 'uncertainty':'95% approximate beta credible interval conditional on development model; excludes model bias', 'training_provenance':model.payload['training_provenance'], 'reason':'Development seasonal model; target-specific transfer and wait/delay scales are simulated assumptions'}


def train_boosted(session, facility_id, directory, minimum=200):
    rows = session.scalars(select(Record).where(Record.kind=='occupancy', Record.entity_id==facility_id, Record.verification=='verified')).all()
    if len(rows)<minimum:
        return {'status':'insufficient_data', 'required_verified_labels':minimum, 'available':len(rows), 'fallback':'seasonal_beta_binomial'}
    from lightgbm import LGBMRegressor
    import joblib
    ordered = sorted((r.payload for r in rows), key=lambda r:r['observed_at'])
    frame = pd.DataFrame(ordered)
    facility = session.get(Entity, facility_id)
    dates = pd.to_datetime(frame.observed_at, utc=True).dt.tz_convert(facility.timezone)
    x = pd.DataFrame({'hour_sin':np.sin(2*np.pi*dates.dt.hour/24), 'hour_cos':np.cos(2*np.pi*dates.dt.hour/24), 'weekday':dates.dt.day_of_week})
    split = int(len(x)*.8)
    model = LGBMRegressor(n_estimators=100, max_depth=4, random_state=2026, verbosity=-1)
    model.fit(x.iloc[:split], frame.occupancy_fraction.iloc[:split])
    errors = np.abs(model.predict(x.iloc[split:])-frame.occupancy_fraction.iloc[split:])
    version = hashlib.sha256(json.dumps(ordered,sort_keys=True).encode()).hexdigest()[:16]
    path = str(Path(directory)/f'lgbm-{facility_id}-{version}.joblib')
    joblib.dump(model, path)
    payload = {'version':version,'facility_id':facility_id,'algorithm':'lightgbm','feature_schema':list(x.columns),'artifact_path':path,'metrics':{'mae':float(errors.mean()),'absolute_residual_q95':float(np.quantile(errors,.95)),'test_rows':len(errors),'split':'temporal_80_20'}, 'training_provenance':{'information_status':'measured','record_ids':[r.id for r in rows]}}
    session.merge(Artifact(id='boosted:'+version,kind='boosted_model',state='ready',payload=payload))
    session.commit()
    return payload
