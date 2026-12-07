"""
Shared fixtures for the backend tests.

SAFETY: the suite DROPS AND RECREATES ALL TABLES before every test. It therefore never
reads DATABASE_URL from your .env (that is your Aiven database). By default it uses a
throw-away SQLite file. To run against Postgres instead, set TEST_DATABASE_URL to a
*separate* database whose URL contains the word "test".
"""
import base64
import json
import os
import shutil
import sys
import tempfile
from collections import namedtuple
from datetime import datetime, timezone
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

# ---- 1. Environment (before any app import) --------------------------------------------
_test_url = os.getenv("TEST_DATABASE_URL")
_tmp_dir = None
if not _test_url:
    _tmp_dir = tempfile.mkdtemp(prefix="bmp-tests-")
    _test_url = f"sqlite:///{Path(_tmp_dir) / 'test.db'}"
elif not _test_url.startswith("sqlite") and "test" not in _test_url.lower():
    pytest.exit("Refusing to run: TEST_DATABASE_URL must contain 'test' (the suite wipes all tables).")

os.environ["DATABASE_URL"] = _test_url
os.environ["APPS_SCRIPT_URL"] = "https://script.example.test/exec"
os.environ["APPS_SCRIPT_SECRET"] = "test-secret"

# ---- 2. SQLite compatibility shims (without altering app/database.py code) -------------
import sqlalchemy  # noqa: E402
from sqlalchemy import event  # noqa: E402
from sqlalchemy.engine import Engine  # noqa: E402
from sqlalchemy.exc import OperationalError  # noqa: E402
from sqlalchemy.types import TypeDecorator  # noqa: E402

# Strip Aiven/Postgres-only connect_args (e.g., sslmode) when database.py creates a SQLite engine
_real_create_engine = sqlalchemy.create_engine


def _test_create_engine(url, *args, **kwargs):
    if str(url).startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False}
        kwargs.pop("pool_size", None)
        kwargs.pop("max_overflow", None)
    return _real_create_engine(url, *args, **kwargs)


sqlalchemy.create_engine = _test_create_engine


# Enforce foreign keys on SQLite so ON DELETE SET NULL / CASCADE match Postgres behavior
@event.listens_for(Engine, "connect")
def _set_sqlite_pragma(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


# SQLite drops tzinfo; return UTC-aware datetimes so comparisons with datetime.now(timezone.utc) work
class _UtcDateTime(TypeDecorator):
    impl = sqlalchemy.DateTime
    cache_ok = True

    def __init__(self, timezone=False):
        super().__init__(timezone=timezone)

    def process_bind_param(self, value, dialect):
        if value is not None and value.tzinfo is not None:
            value = value.astimezone(timezone.utc)
        return value

    def process_result_value(self, value, dialect):
        if value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value


sqlalchemy.DateTime = _UtcDateTime

# ---- 3. Now the app can be imported --------------------------------------------------------
import main  # noqa: E402
from auth import create_session  # noqa: E402
from database import Base, SessionLocal, engine  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from models import Bmp, User, WorkOrder  # noqa: E402
from ratelimit import login_failures_by_email, login_failures_by_ip, signups_by_ip  # noqa: E402
from roles import UserRoles  # noqa: E402
from security import hash_password  # noqa: E402
from statuses import WorkOrderStatus  # noqa: E402
import drive as drive_module

DEFAULT_PASSWORD = "password123"
_DEFAULT_HASH = hash_password(DEFAULT_PASSWORD)

Account = namedtuple("Account", "id email headers")

BMP_PAYLOAD = {
    "tracking_number": "12-AB-0001-1",
    "name": "North Pond",
    "facility_type": "Wet Pond",
    "lat": 39.255,
    "lon": -76.71,
}


def pdf_b64(content: bytes = b"%PDF-1.4 test document") -> str:
    return base64.b64encode(content).decode()


REPORT_PAYLOAD = {
    "filename": "inspection.pdf",
    "pdf": pdf_b64(),
    "bmp_id": "12-AB-0001-1",
    "bmp_name": "North Pond",
}


# ---- Fixtures ---------------------------------------------------------------------------------
@pytest.fixture(scope="session", autouse=True)
def cleanup_temp_db():
    yield
    engine.dispose()
    if _tmp_dir:
        shutil.rmtree(_tmp_dir, ignore_errors=True)


@pytest.fixture(autouse=True)
def clean_state():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    for index in User.__table__.indexes:
        try:
            index.create(bind=engine, checkfirst=True)
        except OperationalError:
            pass
    for limiter in (login_failures_by_email, login_failures_by_ip, signups_by_ip):
        limiter.attempts.clear()
    yield


@pytest.fixture
def client():
    return TestClient(main.app)


@pytest.fixture
def db():
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def make_user(db):
    def _make(email="user@umbc.edu", password=DEFAULT_PASSWORD, role=UserRoles.VISITOR, username="Test User"):
        hashed = _DEFAULT_HASH if password == DEFAULT_PASSWORD else hash_password(password)
        user = User(username=username, email=email, hashed_password=hashed, role=role)
        db.add(user)
        db.commit()
        db.refresh(user)
        return user
    return _make


@pytest.fixture
def account(db, make_user):
    """Create a user and a ready-made session token (skips the login endpoint)."""
    def _account(email, role, username="Test User"):
        user = make_user(email=email, role=role, username=username)
        token = create_session(db, user.id)
        return Account(user.id, user.email, {"Authorization": f"Bearer {token}"})
    return _account


@pytest.fixture
def admin(account):
    return account("admin@umbc.edu", UserRoles.ADMIN, "Ada Admin")


@pytest.fixture
def staff(account):
    return account("staff@umbc.edu", UserRoles.STAFF, "Sam Staff")


@pytest.fixture
def visitor(account):
    return account("visitor@umbc.edu", UserRoles.VISITOR, "Vic Visitor")


@pytest.fixture
def make_order(db):
    def _make(submitter_id=None, bmp_id="12-AB-0001-1", bmp_name="North Pond",
              status=WorkOrderStatus.PENDING, created_at=None, filename="inspection.pdf"):
        created_at = created_at or datetime.now(timezone.utc)
        order = WorkOrder(bmp_id=bmp_id, bmp_name=bmp_name, filename=filename,
                          drive_url="https://drive.example/file", status=status,
                          submitted_by=submitter_id, created_at=created_at, updated_at=created_at)
        db.add(order)
        db.commit()
        db.refresh(order)
        return order
    return _make


@pytest.fixture
def make_bmp(db):
    def _make(tracking_number="12-AB-0001-1", name="North Pond", created_by=None):
        bmp = Bmp(tracking_number=tracking_number, name=name, facility_type="Wet Pond",
                  lat=39.255, lon=-76.71, created_by=created_by)
        db.add(bmp)
        db.commit()
        db.refresh(bmp)
        return bmp
    return _make


class _FakeHttpResponse:
    def __init__(self, payload):
        self._data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()

    def read(self):
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def drive(monkeypatch):
    """Stands in for the Google Apps Script web app. Tweak `drive.response` / `drive.error`."""
    class Drive:
        response = {"ok": True, "id": "file-123", "url": "https://drive.example/file-123"}
        error = None
        calls = []

    state = Drive()
    state.calls = []

    def fake_urlopen(request, timeout=None):
        state.calls.append((request, timeout))
        if state.error:
            raise state.error
        return _FakeHttpResponse(state.response)

    monkeypatch.setattr(drive_module.urllib.request, "urlopen", fake_urlopen)
    return state