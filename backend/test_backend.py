"""
Integration and unit test suite for the FastAPI + SQLAlchemy backend connected
to an Aiven database.

Safety guarantee:
- Never drops tables, truncates tables, or clears pre-existing Aiven data.
- Every record created during a test uses a unique per-run/per-test identifier
  and is explicitly tracked and deleted during teardown in foreign-key-safe order.

Usage:
    pytest test_backend.py -v
"""

import base64
import io
import json
import urllib.error
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError

import main
from auth import create_session, get_current_user, hash_token
from database import SessionLocal
from models import Bmp, Form, LoginSession, User, WorkOrder
from ratelimit import (
    RateLimiter,
    login_failures_by_email,
    login_failures_by_ip,
    signups_by_ip,
)
from roles import UserRoles
from schema import BmpCreate, ReportUpload, RoleUpdate, UserCreate, UserLogin
from security import hash_password, verify_password
from statuses import WorkOrderStatus


# ---------------------------------------------------------------------------
# Helpers & Safe Cleanup Tracker
# ---------------------------------------------------------------------------

def unique_tag() -> str:
    """Short unique token to prevent collisions with existing Aiven rows."""
    return uuid.uuid4().hex[:10]


def make_test_email(label: str = "user") -> str:
    return f"pytest_{label}_{unique_tag()}@umbc.edu"


class TestDataTracker:
    """
    Tracks ONLY rows created by the current test and removes them in
    foreign-key-safe order when the test finishes.
    """

    def __init__(self):
        self.user_ids: set[int] = set()
        self.user_emails: set[str] = set()
        self.session_token_hashes: set[str] = set()
        self.work_order_ids: set[int] = set()
        self.bmp_ids: set[int] = set()
        self.form_ids: set[int] = set()

    def track_user(self, user_id: int | None = None, email: str | None = None):
        if user_id is not None:
            self.user_ids.add(user_id)
        if email is not None:
            self.user_emails.add(email.strip().lower())

    def track_token(self, raw_token: str):
        self.session_token_hashes.add(hash_token(raw_token))

    def track_work_order(self, work_order_id: int):
        self.work_order_ids.add(work_order_id)

    def track_bmp(self, bmp_id: int):
        self.bmp_ids.add(bmp_id)

    def track_form(self, form_id: int):
        self.form_ids.add(form_id)

    def cleanup(self):
        """Delete only tracked test records using a fresh Aiven DB session."""
        db = SessionLocal()
        try:
            # Resolve any user IDs that were only tracked by email (e.g., via POST /users)
            if self.user_emails:
                matched_users = (
                    db.query(User.id)
                    .filter(func.lower(User.email).in_(self.user_emails))
                    .all()
                )
                self.user_ids.update(row[0] for row in matched_users)

            # 1. Work orders (FK -> users.id)
            if self.work_order_ids:
                db.query(WorkOrder).filter(
                    WorkOrder.id.in_(self.work_order_ids)
                ).delete(synchronize_session=False)
            if self.user_ids:
                db.query(WorkOrder).filter(
                    WorkOrder.submitted_by.in_(self.user_ids)
                ).delete(synchronize_session=False)

            # 2. BMPs (FK -> users.id)
            if self.bmp_ids:
                db.query(Bmp).filter(Bmp.id.in_(self.bmp_ids)).delete(
                    synchronize_session=False
                )
            if self.user_ids:
                db.query(Bmp).filter(Bmp.created_by.in_(self.user_ids)).delete(
                    synchronize_session=False
                )

            # 3. Forms (user_id)
            if self.form_ids:
                db.query(Form).filter(Form.id.in_(self.form_ids)).delete(
                    synchronize_session=False
                )
            if self.user_ids:
                db.query(Form).filter(Form.user_id.in_(self.user_ids)).delete(
                    synchronize_session=False
                )

            # 4. Login sessions (FK -> users.id)
            if self.session_token_hashes:
                db.query(LoginSession).filter(
                    LoginSession.token_hash.in_(self.session_token_hashes)
                ).delete(synchronize_session=False)
            if self.user_ids:
                db.query(LoginSession).filter(
                    LoginSession.user_id.in_(self.user_ids)
                ).delete(synchronize_session=False)

            # 5. Users
            if self.user_ids:
                db.query(User).filter(User.id.in_(self.user_ids)).delete(
                    synchronize_session=False
                )

            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()


# ---------------------------------------------------------------------------
# Pytest Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture(autouse=True)
def reset_rate_limiters():
    """Clear in-memory rate-limiter windows before and after every test."""
    for limiter in (login_failures_by_email, login_failures_by_ip, signups_by_ip):
        with limiter.lock:
            limiter.attempts.clear()
    yield
    for limiter in (login_failures_by_email, login_failures_by_ip, signups_by_ip):
        with limiter.lock:
            limiter.attempts.clear()


@pytest.fixture
def tracker():
    """Provides a per-test cleanup tracker that deletes only test-created rows."""
    t = TestDataTracker()
    try:
        yield t
    finally:
        t.cleanup()


@pytest.fixture
def db_session():
    """Provides a real SQLAlchemy session connected to the Aiven database."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture
def client():
    """FastAPI TestClient bound to the application."""
    with TestClient(main.app) as c:
        yield c


@pytest.fixture
def create_test_user(db_session, tracker):
    """Factory to insert a tracked user directly into Aiven with a given role."""
    def _create(
        role: UserRoles = UserRoles.VISITOR,
        password: str = "StrongTestPass!2026",
        label: str = "user",
    ) -> tuple[User, str]:
        email = make_test_email(label)
        user = User(
            username=f"test_{label}_{unique_tag()[:6]}",
            email=email,
            hashed_password=hash_password(password),
            role=role,
        )
        db_session.add(user)
        db_session.commit()
        db_session.refresh(user)
        tracker.track_user(user_id=user.id, email=user.email)
        return user, password

    return _create


@pytest.fixture
def auth_headers_for(db_session, tracker):
    """Factory to create a tracked Bearer session token for a given user."""
    def _make_headers(user: User) -> dict[str, str]:
        token = create_session(db_session, user.id)
        tracker.track_token(token)
        return {"Authorization": f"Bearer {token}"}

    return _make_headers


# ---------------------------------------------------------------------------
# 1. Health Check & Security Headers
# ---------------------------------------------------------------------------

def test_health_check_and_security_headers(client):
    res = client.get("/")
    assert res.status_code == 200
    assert res.json() == {"status": "Healthy"}
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("X-Frame-Options") == "DENY"
    assert res.headers.get("Referrer-Policy") == "no-referrer"
    assert res.headers.get("Cache-Control") == "no-store"


# ---------------------------------------------------------------------------
# 2. Pydantic Schema Validation (No DB writes)
# ---------------------------------------------------------------------------

class TestSchemas:
    def test_user_create_normalizes_and_validates_umbc_email(self):
        payload = UserCreate(
            username="  Alice  ",
            email="Alice.Test@UMBC.EDU",
            password="ValidPassword123!",
        )
        assert payload.username == "Alice"
        assert payload.email == "alice.test@umbc.edu"

    @pytest.mark.parametrize(
        "bad_email",
        [
            "user@gmail.com",
            "user@umbc.edu.evil.com",
            "not-an-email",
        ],
    )
    def test_user_create_rejects_non_umbc_email(self, bad_email):
        with pytest.raises(ValidationError):
            UserCreate(
                username="Bob",
                email=bad_email,
                password="ValidPassword123!",
            )

    def test_user_create_rejects_short_password(self):
        with pytest.raises(ValidationError):
            UserCreate(
                username="Bob",
                email="bob@umbc.edu",
                password="short",
            )

    @pytest.mark.parametrize(
        "raw_role,expected",
        [
            ("admin", UserRoles.ADMIN),
            ("ADMIN", UserRoles.ADMIN),
            ("staff", UserRoles.STAFF),
            ("STAFF", UserRoles.STAFF),
            ("visitor", UserRoles.VISITOR),
            ("Visitor", UserRoles.VISITOR),
        ],
    )
    def test_role_update_accepts_any_casing(self, raw_role, expected):
        assert RoleUpdate(role=raw_role).role == expected

    def test_user_login_normalizes_email(self):
        login = UserLogin(email="  MixedCase@UMBC.EDU ", password="any")
        assert login.email == "mixedcase@umbc.edu"

    def test_report_upload_filename_validation(self):
        valid = ReportUpload(filename="inspection_2026-01.pdf", pdf="JVBERi0=")
        assert valid.filename == "inspection_2026-01.pdf"

        with pytest.raises(ValidationError):
            ReportUpload(filename="../secret.pdf", pdf="JVBERi0=")
        with pytest.raises(ValidationError):
            ReportUpload(filename="report.txt", pdf="JVBERi0=")

    def test_bmp_create_validation_and_normalization(self):
        bmp = BmpCreate(
            tracking_number="  24-ab-1234-1a ",
            name="  Pond A  ",
            facility_type="  Detention Basin ",
            sf_number="  24-ab-1234 ",
            outfall_point="   ",
            drainage_area="",
            in_service=date(2024, 5, 1),
            lat=39.255,
            lon=-76.711,
        )
        assert bmp.tracking_number == "24-AB-1234-1A"
        assert bmp.sf_number == "24-AB-1234"
        assert bmp.name == "Pond A"
        assert bmp.facility_type == "Detention Basin"
        assert bmp.outfall_point is None
        assert bmp.drainage_area is None

    def test_bmp_create_rejects_out_of_campus_coords(self):
        with pytest.raises(ValidationError):
            BmpCreate(
                tracking_number="24-AB-1234-1",
                name="Off Campus",
                facility_type="Swale",
                lat=40.0,
                lon=-76.71,
            )


# ---------------------------------------------------------------------------
# 3. Security, Auth & ORM Persistence on Aiven
# ---------------------------------------------------------------------------

class TestSecurityAndAuth:
    def test_password_hash_and_verify(self):
        pw = "SuperSecretPassphrase!99"
        hashed = hash_password(pw)
        assert hashed != pw
        assert verify_password(pw, hashed) is True
        assert verify_password("WrongPassphrase!99", hashed) is False

    def test_hash_token_is_deterministic_sha256(self):
        digest = hash_token("sample-token")
        assert len(digest) == 64
        assert digest == hash_token("sample-token")
        assert digest != hash_token("other-token")

    def test_get_current_user_valid_and_expired_session(
        self, db_session, tracker, create_test_user
    ):
        user, _ = create_test_user(role=UserRoles.STAFF, label="auth")

        # Valid session
        valid_token = create_session(db_session, user.id)
        tracker.track_token(valid_token)
        fetched = get_current_user(token=valid_token, db=db_session)
        assert fetched.id == user.id

        # Invalid token -> 401
        with pytest.raises(HTTPException) as exc_info:
            get_current_user(token="nonexistent-token-xyz", db=db_session)
        assert exc_info.value.status_code == 401

        # Expired session -> 401 and row removed from Aiven
        expired_raw = f"expired-{unique_tag()}"
        expired_hash = hash_token(expired_raw)
        tracker.track_token(expired_raw)
        db_session.add(
            LoginSession(
                token_hash=expired_hash,
                user_id=user.id,
                expires_at=datetime.now(timezone.utc) - timedelta(minutes=5),
            )
        )
        db_session.commit()

        with pytest.raises(HTTPException) as exc_info:
            get_current_user(token=expired_raw, db=db_session)
        assert exc_info.value.status_code == 401
        assert (
            db_session.query(LoginSession)
            .filter(LoginSession.token_hash == expired_hash)
            .first()
            is None
        )

    def test_models_roundtrip_on_aiven(self, db_session, tracker, create_test_user):
        user, _ = create_test_user(role=UserRoles.ADMIN, label="orm")

        # Form
        form = Form(
            user_id=user.id,
            title="Test Inspection",
            location="North Lot",
            description="Automated Aiven persistence check",
            date_created=datetime.now(timezone.utc),
        )
        db_session.add(form)
        db_session.commit()
        db_session.refresh(form)
        tracker.track_form(form.id)
        assert form.id is not None

        # WorkOrder (verify default status == PENDING)
        wo = WorkOrder(
            bmp_id="99-ZZ-9999-1",
            bmp_name="Test Basin",
            filename="test_report.pdf",
            drive_url="https://drive.google.com/file/d/test/view",
            submitted_by=user.id,
        )
        db_session.add(wo)
        db_session.commit()
        db_session.refresh(wo)
        tracker.track_work_order(wo.id)
        assert wo.status == WorkOrderStatus.PENDING
        assert wo.submitter.id == user.id

        # Bmp
        num = f"99-ZZ-{uuid.uuid4().int % 9000 + 1000}-1"
        bmp = Bmp(
            tracking_number=num,
            name="Test Bioretention",
            facility_type="Bioretention",
            lat=39.255,
            lon=-76.711,
            created_by=user.id,
        )
        db_session.add(bmp)
        db_session.commit()
        db_session.refresh(bmp)
        tracker.track_bmp(bmp.id)
        assert bmp.creator.id == user.id


# ---------------------------------------------------------------------------
# 4. User Signup & Listing Endpoints (POST /users, GET /users)
# ---------------------------------------------------------------------------

class TestUserEndpoints:
    def test_signup_creates_visitor_and_rejects_duplicate_case_insensitive(
        self, client, db_session, tracker
    ):
        email = make_test_email("signup")
        tracker.track_user(email=email)

        res = client.post(
            "/users",
            json={
                "username": "NewTester",
                "email": email,
                "password": "ValidPassword123!",
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["message"] == "User created successfully!"
        assert body["username"] == "NewTester"
        tracker.track_user(user_id=body["user_id"], email=email)

        # Verify persisted role in Aiven defaults to VISITOR
        created = db_session.get(User, body["user_id"])
        assert created is not None
        assert created.role == UserRoles.VISITOR

        # Duplicate with uppercase email -> 409
        dup = client.post(
            "/users",
            json={
                "username": "AnotherName",
                "email": email.upper(),
                "password": "ValidPassword123!",
            },
        )
        assert dup.status_code == 409

    def test_get_users_rbac(self, client, create_test_user, auth_headers_for):
        visitor, _ = create_test_user(role=UserRoles.VISITOR, label="vis")
        staff, _ = create_test_user(role=UserRoles.STAFF, label="stf")
        admin, _ = create_test_user(role=UserRoles.ADMIN, label="adm")

        # Unauthenticated -> 401
        assert client.get("/users").status_code == 401

        # Visitor -> 403
        assert (
            client.get("/users", headers=auth_headers_for(visitor)).status_code == 403
        )

        # Staff -> 403
        assert (
            client.get("/users", headers=auth_headers_for(staff)).status_code == 403
        )

        # Admin -> 200 and includes our test users (without touching existing users)
        res = client.get("/users", headers=auth_headers_for(admin))
        assert res.status_code == 200
        returned_ids = {u["id"] for u in res.json()}
        assert {visitor.id, staff.id, admin.id}.issubset(returned_ids)


# ---------------------------------------------------------------------------
# 5. Login & Logout Endpoints (POST /login, POST /logout)
# ---------------------------------------------------------------------------

class TestLoginLogoutEndpoints:
    def test_login_success_and_logout_invalidates_token(
        self, client, tracker, create_test_user
    ):
        admin, password = create_test_user(role=UserRoles.ADMIN, label="login")

        res = client.post(
            "/login",
            json={"email": admin.email.upper(), "password": password},
        )
        assert res.status_code == 200
        data = res.json()
        assert data["token_type"] == "bearer"
        assert data["role"] == UserRoles.ADMIN.value
        assert data["username"] == admin.username
        token = data["access_token"]
        tracker.track_token(token)

        headers = {"Authorization": f"Bearer {token}"}
        assert client.get("/users", headers=headers).status_code == 200

        # Logout
        logout_res = client.post("/logout", headers=headers)
        assert logout_res.status_code == 204

        # Token is no longer accepted
        assert client.get("/users", headers=headers).status_code == 401

    def test_login_invalid_credentials(self, client, create_test_user):
        user, _ = create_test_user(role=UserRoles.VISITOR, label="badpw")

        # Wrong password
        res_bad_pw = client.post(
            "/login", json={"email": user.email, "password": "NotTheRightPassword!"}
        )
        assert res_bad_pw.status_code == 401

        # Nonexistent email
        res_no_user = client.post(
            "/login",
            json={"email": make_test_email("ghost"), "password": "SomePassword123!"},
        )
        assert res_no_user.status_code == 401


# ---------------------------------------------------------------------------
# 6. Rate Limiting
# ---------------------------------------------------------------------------

class TestRateLimiting:
    def test_rate_limiter_unit_behavior(self):
        rl = RateLimiter(limit=2, window_seconds=60)
        rl.check("k1")
        rl.hit("k1")
        rl.hit("k1")

        with pytest.raises(HTTPException) as exc_info:
            rl.check("k1")
        assert exc_info.value.status_code == 429
        assert "Retry-After" in exc_info.value.headers

        rl.reset("k1")
        rl.check("k1")  # should not raise after reset

    def test_login_rate_limit_blocks_after_five_failures(
        self, client, tracker, create_test_user
    ):
        user, password = create_test_user(role=UserRoles.VISITOR, label="rl")

        for _ in range(5):
            r = client.post(
                "/login", json={"email": user.email, "password": "WrongPassword123!"}
            )
            assert r.status_code == 401

        # 6th attempt should be rate-limited (429) even with correct password
        r6 = client.post("/login", json={"email": user.email, "password": password})
        assert r6.status_code == 429
        assert "Retry-After" in r6.headers

    def test_signup_rate_limit_blocks_after_ten_attempts(self, client, tracker):
        existing_email = make_test_email("rl_signup")
        tracker.track_user(email=existing_email)

        # 1st signup succeeds; next 9 hit 409 duplicate (still counted by signups_by_ip)
        for i in range(10):
            r = client.post(
                "/users",
                json={
                    "username": f"RateUser{i}",
                    "email": existing_email,
                    "password": "ValidPassword123!",
                },
            )
            if i == 0:
                assert r.status_code == 200
                tracker.track_user(user_id=r.json()["user_id"], email=existing_email)
            else:
                assert r.status_code == 409

        # 11th attempt from same IP -> 429
        r11 = client.post(
            "/users",
            json={
                "username": "BlockedUser",
                "email": make_test_email("blocked"),
                "password": "ValidPassword123!",
            },
        )
        assert r11.status_code == 429


# ---------------------------------------------------------------------------
# 7. Report Upload Endpoint (POST /reports) with Mocked Google Drive
# ---------------------------------------------------------------------------

class _FakeUrlopenResponse:
    def __init__(self, payload: dict):
        self._body = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class TestReportUploadEndpoint:
    VALID_PDF_B64 = base64.b64encode(b"%PDF-1.4\n%fake-test-pdf\n%%EOF").decode()

    def test_upload_report_requires_staff_or_admin(
        self, client, create_test_user, auth_headers_for
    ):
        visitor, _ = create_test_user(role=UserRoles.VISITOR, label="rep_vis")
        payload = {"filename": "test.pdf", "pdf": self.VALID_PDF_B64}

        assert client.post("/reports", json=payload).status_code == 401
        assert (
            client.post(
                "/reports", json=payload, headers=auth_headers_for(visitor)
            ).status_code
            == 403
        )

    def test_upload_report_missing_apps_script_config_returns_500(
        self, client, monkeypatch, create_test_user, auth_headers_for
    ):
        staff, _ = create_test_user(role=UserRoles.STAFF, label="rep_cfg")
        monkeypatch.setattr(main, "APPS_SCRIPT_URL", None)
        monkeypatch.setattr(main, "APPS_SCRIPT_SECRET", None)

        res = client.post(
            "/reports",
            json={"filename": "test.pdf", "pdf": self.VALID_PDF_B64},
            headers=auth_headers_for(staff),
        )
        assert res.status_code == 500

    def test_upload_report_rejects_invalid_base64_and_non_pdf(
        self, client, monkeypatch, create_test_user, auth_headers_for
    ):
        staff, _ = create_test_user(role=UserRoles.STAFF, label="rep_bad")
        monkeypatch.setattr(main, "APPS_SCRIPT_URL", "https://example.invalid/script")
        monkeypatch.setattr(main, "APPS_SCRIPT_SECRET", "test-secret")
        headers = auth_headers_for(staff)

        # Invalid base64
        r1 = client.post(
            "/reports",
            json={"filename": "bad.pdf", "pdf": "!!!not-base64!!!"},
            headers=headers,
        )
        assert r1.status_code == 400

        # Valid base64 but not a PDF
        not_pdf = base64.b64encode(b"<html>not a pdf</html>").decode()
        r2 = client.post(
            "/reports",
            json={"filename": "fake.pdf", "pdf": not_pdf},
            headers=headers,
        )
        assert r2.status_code == 400

    def test_upload_report_handles_drive_errors(
        self, client, monkeypatch, create_test_user, auth_headers_for
    ):
        staff, _ = create_test_user(role=UserRoles.STAFF, label="rep_502")
        monkeypatch.setattr(main, "APPS_SCRIPT_URL", "https://example.invalid/script")
        monkeypatch.setattr(main, "APPS_SCRIPT_SECRET", "test-secret")
        headers = auth_headers_for(staff)

        # Network error -> 502
        def _raise_url_error(*args, **kwargs):
            raise urllib.error.URLError("simulated outage")

        monkeypatch.setattr(main.urllib.request, "urlopen", _raise_url_error)
        r1 = client.post(
            "/reports",
            json={"filename": "test.pdf", "pdf": self.VALID_PDF_B64},
            headers=headers,
        )
        assert r1.status_code == 502

        # Apps Script returns ok=False -> 502
        monkeypatch.setattr(
            main.urllib.request,
            "urlopen",
            lambda *a, **kw: _FakeUrlopenResponse({"ok": False}),
        )
        r2 = client.post(
            "/reports",
            json={"filename": "test.pdf", "pdf": self.VALID_PDF_B64},
            headers=headers,
        )
        assert r2.status_code == 502

    def test_upload_report_success_creates_work_order_in_aiven(
        self, client, db_session, monkeypatch, tracker, create_test_user, auth_headers_for
    ):
        staff, _ = create_test_user(role=UserRoles.STAFF, label="rep_ok")
        monkeypatch.setattr(main, "APPS_SCRIPT_URL", "https://example.invalid/script")
        monkeypatch.setattr(main, "APPS_SCRIPT_SECRET", "test-secret")
        monkeypatch.setattr(
            main.urllib.request,
            "urlopen",
            lambda *a, **kw: _FakeUrlopenResponse(
                {
                    "ok": True,
                    "id": "fake-drive-id-123",
                    "url": "https://drive.google.com/file/d/fake-drive-id-123/view",
                }
            ),
        )

        res = client.post(
            "/reports",
            json={
                "filename": "pytest_inspection.pdf",
                "pdf": self.VALID_PDF_B64,
                "bmp_id": "24-AB-1234-1",
                "bmp_name": "Test Stormwater Pond",
            },
            headers=auth_headers_for(staff),
        )
        assert res.status_code == 200
        body = res.json()
        assert body["message"] == "Report saved"
        assert body["drive_file_id"] == "fake-drive-id-123"
        wo_id = body["work_order_id"]
        tracker.track_work_order(wo_id)

        # Verify WorkOrder persisted in Aiven
        wo = db_session.get(WorkOrder, wo_id)
        assert wo is not None
        assert wo.filename == "pytest_inspection.pdf"
        assert wo.bmp_id == "24-AB-1234-1"
        assert wo.status == WorkOrderStatus.PENDING
        assert wo.submitted_by == staff.id
