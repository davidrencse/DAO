from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from dao.api import create_app
from dao.catalog import NYU, facility_id
from dao.config import Settings
from dao.db import Student
from dao.ingestion import Incoming, upsert_records
from dao.schemas import Preferences

DAY='2026-12-12'


@pytest.fixture
def app(tmp_path):
    app=create_app(Settings(database_url='sqlite://',artifact_dir=str(tmp_path/'models')))
    with TestClient(app) as client:
        app.test_client=client
        yield app


@pytest.fixture
def client(app):
    return app.test_client


@pytest.fixture
def student(client):
    result=client.post('/api/v1/students',json={}).json()
    return result['id'],{'X-Student-Token':result['access_token']}


@pytest.fixture
def known_hours(app):
    with app.state.sessions() as session:
        for key in ('bobst','dibner','404','palladium','paulson','brooklyn-gym'):
            for day in ('2026-12-11',DAY,'2026-12-13'):
                upsert_records(session,'test-hours',[Incoming('hours',key+':'+day,{'date':day,'intervals':[[day+'T00:00:00-05:00',day+'T23:59:00-05:00']],'authority_rank':0},'https://nyu.libcal.com/',facility_id(key))])
        session.commit()
