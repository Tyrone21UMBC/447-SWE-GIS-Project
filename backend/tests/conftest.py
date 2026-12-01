"""Shared fixtures.

The environment must be set BEFORE importing anything from the app: database.py raises
at import without DATABASE_URL, and main.py builds tables and reads the Drive settings
at import time.

Default is in-memory SQLite (fast, no setup). To test against Postgres instead, point
TEST_DATABASE_URL at a throwaway database whose name contains "test"; every test drops
and recreates all tables in it.
"""
import os
import sys
from pathlib import Path

TEST_DB = os.getenv("TEST_DATABASE_URL", "sqlite://")
IS_SQLITE = TEST_DB.startswith("sqlite")
if not IS_SQLITE:
    assert "test" in TEST_DB, "Refusing to wipe a database whose URL doesn't contain 'test'"

BACKEND = Path(__file__).resolve().parents[2] / "backend"
assert (BACKEND / "database.py").exists(), f"backend folder not found at {BACKEND}"
sys.path.insert(0, str(BACKEND))

os.environ["DATABASE_URL"] = TEST_DB          # overrides any real URL from .env / your shell
os.environ["APPS_SCRIPT_URL"] = "http://drive.test/script"
os.environ["APPS_SCRIPT_SECRET"] = "test-secret"

from dataclasses import dataclass
from datetime import timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import DateTime, create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from sqlalchemy.types import TypeDecorator

import ratelimit
from database import Base, get_db
from main import app
from models import User
from roles import UserRoles


# SQLite hands back naive datetimes even for DateTime(timezone=True), and auth.py compares
# expires_at with an aware datetime.now(timezone.utc). That would raise TypeError on SQLite
# (Postgres is fine). Re-type those columns so tests behave like production.
class UTCDateTime(TypeDecorator):
    impl = DateTime
    cache_ok = True

    def process_result_value(self, value, dialect):
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


if IS_SQLITE:
    for table in Base.metadata.tables.values():
        for column in table.columns:
            if isinstance(column.type, DateTime) and column.type.timezone:
                column.type = UTCDateTime(timezone=True)
    engine = create_engine(TEST_DB, connect_args={"check_same_thread": False}, poolclass=StaticPool)
else:
    engine = create_engine(TEST_DB)

TestSession = sessionmaker(bind=engine, autoflush=False)


def override_get_db():
    session = TestSession()
    try:
        yield session
    finally:
        session.close()


app.dependency_overrides[get_db] = override_get_db


@pytest.fixture(autouse=True)
def fresh_state():
    """Empty tables and zeroed rate limiters before every test."""
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    for limiter in (ratelimit.login_failures_by_email,
                    ratelimit.login_failures_by_ip,
                    ratelimit.signups_by_ip):
        limiter.attempts.clear()
    yield


@pytest.fixture
def client():
    return TestClient(app)


@pytest.fixture
def db():
    """The session factory: use `with db() as s:` to read or change rows directly."""
    return TestSession


@dataclass
class Account:
    id: int
    email: str
    password: str
    headers: dict


@pytest.fixture
def make_user(client, db):
    """make_user("ADMIN") signs up, promotes (new accounts are VISITORs), logs in."""
    count = 0

    def make(role="VISITOR", email=None, password="correct-horse-battery", username="tester"):
        nonlocal count
        count += 1
        email = email or f"user{count}@umbc.edu"
        r = client.post("/users", json={"username": username, "email": email, "password": password})
        assert r.status_code == 200, r.text
        with db() as s:
            user = s.query(User).filter(User.email == email.lower()).one()
            user.role = UserRoles[role]
            s.commit()
            user_id = user.id
        r = client.post("/login", json={"email": email, "password": password})
        assert r.status_code == 200, r.text
        return Account(user_id, email, password, {"Authorization": f"Bearer {r.json()['access_token']}"})

    return make
