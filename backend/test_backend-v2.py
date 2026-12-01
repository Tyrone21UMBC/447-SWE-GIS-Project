"""
Integration and unit test suite for the FastAPI + SQLAlchemy backend connected
to an Aiven database, covering main.py, routers (users, work_orders, bmps),
models, schemas, auth, security, and rate limiting.

Safety guarantee:
- Never drops tables, truncates tables, or clears pre-existing Aiven data.
- Every record created during a test uses a unique per-run/per-test identifier
  and is explicitly tracked and deleted during teardown in foreign-key-safe order.
- Assertions against list endpoints tolerate pre-existing Aiven records.

Usage:
    pytest test_backend-v2.py -v
"""

import base64
import json
import urllib.error
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func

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


def make_test_tracking_number() -> str:
    """Generate a valid, collision-resistant SWM tracking number."""
    suffix = uuid.uuid4().int % 9000 + 1000
    letter = chr(ord("A") + (uuid.uuid4().int % 26))
    return f"99-ZZ-{suffix}-9{letter}"


def nonexistent_id(db_session, model) -> int:
    """Return an integer ID guaranteed not to exist in the given table."""
    max_id = db_session.query(func.coalesce(func.max(model.id), 0)).scalar() or 0
    return int(max_id) + 100_000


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
        self.bmp_tracking_numbers: set[str] = set()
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

    def track_bmp(self, bmp_id: int | None = None, tracking_number: str | None = None):
        if bmp_id is not None:
            self.bmp_ids.add(bmp_id)
        if tracking_number is not None:
            self.bmp_tracking_numbers.add(tracking_number.strip().upper())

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
            if self.bmp_tracking_numbers:
                db.query(Bmp).filter(
                    Bmp.tracking_number.in_(self.bmp_tracking_numbers)
                ).delete(synchronize_session=False)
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


@pytest.fixture
def create_test_work_order(db_session, tracker):
    """Factory to insert a tracked WorkOrder directly into Aiven."""
    def _create(
        submitted_by: int | None,
        status: WorkOrderStatus = WorkOrderStatus.PENDING,
        created_at: datetime | None = None,
        filename: str | None = None,
    ) -> WorkOrder:
        now = created_at or datetime.now(timezone.utc)
        order = WorkOrder(
            bmp_id="99-ZZ-1234-1",
            bmp_name="Pytest Basin",
            filename=filename or f"pytest_wo_{unique_tag()[:6]}.pdf",
            drive_url=f"https://drive.google.com/file/d/{unique_tag()}/view",
            status=status,
            submitted_by=submitted_by,
            created_at=now,
            updated_at=now,
        )
        db_session.add(order)
        db_session.commit()
        db_session.refresh(order)
        tracker.track_work_order(order.id)
        return order

    return _create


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
        num = make_test_tracking_number()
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
        tracker.track_bmp(bmp_id=bmp.id, tracking_number=num)
        assert bmp.creator.id == user.id


# ---------------------------------------------------------------------------
# 4. User Endpoints (POST /users, GET /users, GET /users/me, PATCH /users/{id}/role)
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

        assert client.get("/users").status_code == 401
        assert client.get("/users", headers=auth_headers_for(visitor)).status_code == 403
        assert client.get("/users", headers=auth_headers_for(staff)).status_code == 403

        res = client.get("/users", headers=auth_headers_for(admin))
        assert res.status_code == 200
        returned_ids = {u["id"] for u in res.json()}
        assert {visitor.id, staff.id, admin.id}.issubset(returned_ids)

    def test_get_me_authenticated_and_unauthenticated(
        self, client, create_test_user, auth_headers_for
    ):
        assert client.get("/users/me").status_code == 401

        staff, _ = create_test_user(role=UserRoles.STAFF, label="me")
        res = client.get("/users/me", headers=auth_headers_for(staff))
        assert res.status_code == 200
        assert res.json() == {
            "id": staff.id,
            "email": staff.email,
            "role": UserRoles.STAFF.value,
        }

    def test_patch_user_role_rbac_and_validation(
        self, client, db_session, create_test_user, auth_headers_for
    ):
        admin, _ = create_test_user(role=UserRoles.ADMIN, label="role_adm")
        staff, _ = create_test_user(role=UserRoles.STAFF, label="role_stf")
        target, _ = create_test_user(role=UserRoles.VISITOR, label="role_tgt")

        admin_headers = auth_headers_for(admin)
        staff_headers = auth_headers_for(staff)

        # Unauthenticated -> 401; non-admin -> 403
        assert (
            client.patch(f"/users/{target.id}/role", json={"role": "staff"}).status_code
            == 401
        )
        assert (
            client.patch(
                f"/users/{target.id}/role",
                json={"role": "staff"},
                headers=staff_headers,
            ).status_code
            == 403
        )

        # Admin cannot change their own role -> 400
        self_res = client.patch(
            f"/users/{admin.id}/role",
            json={"role": "visitor"},
            headers=admin_headers,
        )
        assert self_res.status_code == 400

        # Nonexistent user -> 404
        missing_id = nonexistent_id(db_session, User)
        missing_res = client.patch(
            f"/users/{missing_id}/role",
            json={"role": "staff"},
            headers=admin_headers,
        )
        assert missing_res.status_code == 404

        # Valid role change with mixed casing -> 200 and persisted in Aiven
        ok_res = client.patch(
            f"/users/{target.id}/role",
            json={"role": "staff"},
            headers=admin_headers,
        )
        assert ok_res.status_code == 200
        assert ok_res.json()["id"] == target.id
        assert ok_res.json()["role"] == UserRoles.STAFF.value

        db_session.expire_all()
        refreshed = db_session.get(User, target.id)
        assert refreshed.role == UserRoles.STAFF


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
        assert client.get("/users/me", headers=headers).status_code == 200

        logout_res = client.post("/logout", headers=headers)
        assert logout_res.status_code == 204
        assert client.get("/users/me", headers=headers).status_code == 401

    def test_login_invalid_credentials(self, client, create_test_user):
        user, _ = create_test_user(role=UserRoles.VISITOR, label="badpw")

        res_bad_pw = client.post(
            "/login", json={"email": user.email, "password": "NotTheRightPassword!"}
        )
        assert res_bad_pw.status_code == 401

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
        rl.check("k1")

    def test_login_rate_limit_blocks_after_five_failures(
        self, client, create_test_user
    ):
        user, password = create_test_user(role=UserRoles.VISITOR, label="rl")

        for _ in range(5):
            r = client.post(
                "/login", json={"email": user.email, "password": "WrongPassword123!"}
            )
            assert r.status_code == 401

        r6 = client.post("/login", json={"email": user.email, "password": password})
        assert r6.status_code == 429
        assert "Retry-After" in r6.headers

    def test_signup_rate_limit_blocks_after_ten_attempts(self, client, tracker):
        existing_email = make_test_email("rl_signup")
        tracker.track_user(email=existing_email)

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

        r1 = client.post(
            "/reports",
            json={"filename": "bad.pdf", "pdf": "!!!not-base64!!!"},
            headers=headers,
        )
        assert r1.status_code == 400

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

        def _raise_url_error(*args, **kwargs):
            raise urllib.error.URLError("simulated outage")

        monkeypatch.setattr(main.urllib.request, "urlopen", _raise_url_error)
        r1 = client.post(
            "/reports",
            json={"filename": "test.pdf", "pdf": self.VALID_PDF_B64},
            headers=headers,
        )
        assert r1.status_code == 502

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

        wo = db_session.get(WorkOrder, wo_id)
        assert wo is not None
        assert wo.filename == "pytest_inspection.pdf"
        assert wo.bmp_id == "24-AB-1234-1"
        assert wo.status == WorkOrderStatus.PENDING
        assert wo.submitted_by == staff.id


# ---------------------------------------------------------------------------
# 8. BMPs Router (GET /bmps, POST /bmps, DELETE /bmps/{bmp_id})
# ---------------------------------------------------------------------------

class TestBmpsRouter:
    def _sample_bmp_payload(self, tracking_number: str) -> dict:
        return {
            "tracking_number": tracking_number.lower(),
            "name": "  Pytest Stormwater Facility  ",
            "facility_type": "Bioretention",
            "sf_number": "99-zz-1234",
            "outfall_point": "OF-1",
            "drainage_area": "1.2 ac",
            "in_service": "2024-06-15",
            "lat": 39.255,
            "lon": -76.711,
        }

    def test_bmps_create_list_duplicate_and_delete(
        self, client, db_session, tracker, create_test_user, auth_headers_for
    ):
        staff, _ = create_test_user(role=UserRoles.STAFF, label="bmp_stf")
        admin, _ = create_test_user(role=UserRoles.ADMIN, label="bmp_adm")
        admin_headers = auth_headers_for(admin)
        staff_headers = auth_headers_for(staff)

        tracking = make_test_tracking_number()
        tracker.track_bmp(tracking_number=tracking)
        payload = self._sample_bmp_payload(tracking)

        # RBAC on POST /bmps
        assert client.post("/bmps", json=payload).status_code == 401
        assert client.post("/bmps", json=payload, headers=staff_headers).status_code == 403

        # Admin creates BMP -> 201 with normalized fields and creator username
        create_res = client.post("/bmps", json=payload, headers=admin_headers)
        assert create_res.status_code == 201
        created = create_res.json()
        bmp_id = created["id"]
        tracker.track_bmp(bmp_id=bmp_id, tracking_number=tracking)

        assert created["tracking_number"] == tracking
        assert created["sf_number"] == "99-ZZ-1234"
        assert created["name"] == "Pytest Stormwater Facility"
        assert created["created_by"] == admin.username

        # Duplicate tracking number -> 409
        dup_res = client.post("/bmps", json=payload, headers=admin_headers)
        assert dup_res.status_code == 409

        # Public GET /bmps (no auth required) includes our created BMP & is sorted
        list_res = client.get("/bmps")
        assert list_res.status_code == 200
        items = list_res.json()
        tracking_numbers = [b["tracking_number"] for b in items]
        assert tracking in tracking_numbers
        assert tracking_numbers == sorted(tracking_numbers)

        # RBAC on DELETE /bmps/{bmp_id}
        assert client.delete(f"/bmps/{bmp_id}").status_code == 401
        assert client.delete(f"/bmps/{bmp_id}", headers=staff_headers).status_code == 403

        # Admin deletes BMP -> 204, and subsequent delete -> 404
        del_res = client.delete(f"/bmps/{bmp_id}", headers=admin_headers)
        assert del_res.status_code == 204
        assert db_session.get(Bmp, bmp_id) is None

        missing_res = client.delete(
            f"/bmps/{nonexistent_id(db_session, Bmp)}", headers=admin_headers
        )
        assert missing_res.status_code == 404


# ---------------------------------------------------------------------------
# 9. Work Orders Router (GET /work-orders, PATCH /work-orders/{order_id})
# ---------------------------------------------------------------------------

class TestWorkOrdersRouter:
    def test_list_work_orders_rbac_ordering_and_limit(
        self, client, create_test_user, auth_headers_for, create_test_work_order
    ):
        visitor, _ = create_test_user(role=UserRoles.VISITOR, label="wo_vis")
        staff, _ = create_test_user(role=UserRoles.STAFF, label="wo_stf")
        admin, _ = create_test_user(role=UserRoles.ADMIN, label="wo_adm")

        # RBAC
        assert client.get("/work-orders").status_code == 401
        assert (
            client.get("/work-orders", headers=auth_headers_for(visitor)).status_code
            == 403
        )
        assert (
            client.get("/work-orders", headers=auth_headers_for(staff)).status_code
            == 403
        )

        # Create two work orders with distinct timestamps
        now = datetime.now(timezone.utc)
        older = create_test_work_order(
            submitted_by=staff.id, created_at=now - timedelta(minutes=2)
        )
        newer = create_test_work_order(
            submitted_by=staff.id, created_at=now + timedelta(seconds=5)
        )

        admin_headers = auth_headers_for(admin)
        res = client.get("/work-orders", headers=admin_headers)
        assert res.status_code == 200
        items = res.json()
        ids = [o["id"] for o in items]
        assert newer.id in ids and older.id in ids
        # Newest first
        assert ids.index(newer.id) < ids.index(older.id)

        # Submitter username is populated
        newer_item = next(o for o in items if o["id"] == newer.id)
        assert newer_item["submitted_by"] == staff.username

        # Limit parameter (clamped to >= 1)
        res_limit_1 = client.get("/work-orders?limit=1", headers=admin_headers)
        assert res_limit_1.status_code == 200
        assert len(res_limit_1.json()) == 1

        res_limit_zero = client.get("/work-orders?limit=0", headers=admin_headers)
        assert res_limit_zero.status_code == 200
        assert len(res_limit_zero.json()) == 1

    def test_patch_work_order_status_rbac_and_persistence(
        self,
        client,
        db_session,
        create_test_user,
        auth_headers_for,
        create_test_work_order,
    ):
        staff, _ = create_test_user(role=UserRoles.STAFF, label="wop_stf")
        admin, _ = create_test_user(role=UserRoles.ADMIN, label="wop_adm")
        order = create_test_work_order(
            submitted_by=staff.id,
            status=WorkOrderStatus.PENDING,
            created_at=datetime.now(timezone.utc) - timedelta(minutes=5),
        )

        admin_headers = auth_headers_for(admin)
        staff_headers = auth_headers_for(staff)

        # RBAC
        assert (
            client.patch(
                f"/work-orders/{order.id}", json={"status": "in_progress"}
            ).status_code
            == 401
        )
        assert (
            client.patch(
                f"/work-orders/{order.id}",
                json={"status": "in_progress"},
                headers=staff_headers,
            ).status_code
            == 403
        )

        # Nonexistent order -> 404
        missing_id = nonexistent_id(db_session, WorkOrder)
        assert (
            client.patch(
                f"/work-orders/{missing_id}",
                json={"status": "completed"},
                headers=admin_headers,
            ).status_code
            == 404
        )

        # Invalid status -> 422
        assert (
            client.patch(
                f"/work-orders/{order.id}",
                json={"status": "not_a_real_status"},
                headers=admin_headers,
            ).status_code
            == 422
        )

        # Valid status update -> 200, updated_at advances, persisted in Aiven
        prev_updated_at = order.updated_at
        res = client.patch(
            f"/work-orders/{order.id}",
            json={"status": WorkOrderStatus.COMPLETED.value},
            headers=admin_headers,
        )
        assert res.status_code == 200
        body = res.json()
        assert body["id"] == order.id
        assert body["status"] == WorkOrderStatus.COMPLETED.value
        assert body["submitted_by"] == staff.username

        db_session.expire_all()
        refreshed = db_session.get(WorkOrder, order.id)
        assert refreshed.status == WorkOrderStatus.COMPLETED
        assert refreshed.updated_at > prev_updated_at
