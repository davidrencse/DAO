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

# Every fixture in this suite describes the planning day ``DAY``. Without a
# fixed reference instant the suite silently decays: once the wall clock passes
# ``DAY`` the booking-window, "already started" and stale-event guards begin to
# reject the fixtures and unrelated assertions fail. Pinning the clock to the
# morning before ``DAY`` keeps every test hermetic and reproducible.
FROZEN_NOW=datetime(2026,12,11,17,0,tzinfo=timezone.utc)

# Modules that bind ``dao.db.now`` at import time (``from .db import now``) keep
# their own reference, so each one has to be patched individually. Modules that
# import it lazily inside a function (dao.day_inputs) resolve dao.db.now.
CLOCK_MODULES=('dao.db','dao.api','dao.optimizer','dao.temporal','dao.events','dao.forecast','dao.ingestion','dao.maps','dao.plan_chat','dao.planning','dao.reservations')


@pytest.fixture(autouse=True)
def frozen_clock(monkeypatch):
    """Pin the service clock to :data:`FROZEN_NOW` for every test.

    Individual tests may still override a module's ``now`` afterwards to
    exercise a different instant; the later ``monkeypatch.setattr`` wins.
    """
    for module in CLOCK_MODULES:
        monkeypatch.setattr(f'{module}.now',lambda: FROZEN_NOW)
    return FROZEN_NOW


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
