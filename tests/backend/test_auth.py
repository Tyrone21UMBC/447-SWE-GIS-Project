from datetime import datetime, timedelta, timezone

import pytest
from auth import hash_token
from models import LoginSession, User

SIGNUP = {"username": "alice", "email": "alice@umbc.edu", "password": "correct-horse-battery"}
LOGIN = {"email": SIGNUP["email"], "password": SIGNUP["password"]}


def test_health(client):
    assert client.get("/").json() == {"status": "Healthy"}


def test_security_headers_on_every_response(client):
    r = client.get("/")
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert r.headers["X-Frame-Options"] == "DENY"
    assert r.headers["Cache-Control"] == "no-store"


# ---------- sign-up ----------

def test_signup_creates_a_visitor(client):
    r = client.post("/users", json=SIGNUP)
    assert r.status_code == 200
    assert r.json()["username"] == "alice"
    assert client.post("/login", json=LOGIN).json()["role"] == "VISITOR"


@pytest.mark.parametrize("change", [
    {"email": "alice@gmail.com"},
    {"email": "alice@umbc.edu.evil.com"},   # a pattern-only check would let this through
    {"email": "not-an-email"},
    {"password": "x" * 11},
    {"password": "x" * 129},
    {"username": ""},
    {"username": "   "},
    {"username": "x" * 51},
], ids=["non-umbc", "lookalike-domain", "not-an-email", "pw-too-short", "pw-too-long",
        "empty-username", "blank-username", "long-username"])
def test_signup_validation(client, change):
    assert client.post("/users", json={**SIGNUP, **change}).status_code == 422


def test_email_is_stored_lowercase(client):
    client.post("/users", json={**SIGNUP, "email": "Alice@UMBC.edu"})
    assert client.post("/login", json=LOGIN).status_code == 200


def test_duplicate_email_ignoring_case(client):
    assert client.post("/users", json=SIGNUP).status_code == 200
    r = client.post("/users", json={**SIGNUP, "email": "ALICE@umbc.edu"})
    assert r.status_code == 409


def test_password_is_not_stored_in_plain_text(client, db):
    client.post("/users", json=SIGNUP)
    with db() as s:
        stored = s.query(User).one().hashed_password
    assert stored != SIGNUP["password"] and stored.startswith("$argon2")


def test_signup_rate_limit_per_ip(client):
    for i in range(10):
        assert client.post("/users", json={**SIGNUP, "email": f"u{i}@umbc.edu"}).status_code == 200
    r = client.post("/users", json={**SIGNUP, "email": "u10@umbc.edu"})
    assert r.status_code == 429


# ---------- login ----------

def test_login_success_shape(client):
    client.post("/users", json=SIGNUP)
    r = client.post("/login", json=LOGIN)
    assert r.status_code == 200
    body = r.json()
    assert body["token_type"] == "bearer" and body["username"] == "alice"
    assert len(body["access_token"]) > 20


def test_login_normalizes_email(client):
    client.post("/users", json=SIGNUP)
    r = client.post("/login", json={**LOGIN, "email": "  ALICE@umbc.EDU "})
    assert r.status_code == 200


def test_wrong_password_and_unknown_email_look_identical(client):
    client.post("/users", json=SIGNUP)
    wrong_pw = client.post("/login", json={**LOGIN, "password": "nope"})
    no_user = client.post("/login", json={"email": "nobody@umbc.edu", "password": "nope"})
    assert wrong_pw.status_code == no_user.status_code == 401
    assert wrong_pw.json() == no_user.json()


def test_overlong_password_is_rejected_before_hashing(client):
    r = client.post("/login", json={**LOGIN, "password": "x" * 129})
    assert r.status_code == 422


def test_login_locks_after_5_failures_per_email(client, make_user):
    make_user(email="alice@umbc.edu")
    other = make_user(email="bob@umbc.edu")
    for _ in range(5):
        assert client.post("/login", json={**LOGIN, "password": "bad"}).status_code == 401
    locked = client.post("/login", json=LOGIN)   # even the right password is refused now
    assert locked.status_code == 429
    assert int(locked.headers["Retry-After"]) > 0
    # another account is unaffected
    assert client.post("/login", json={"email": other.email, "password": other.password}).status_code == 200


def test_successful_login_resets_the_email_counter(client, make_user):
    make_user(email="alice@umbc.edu")
    bad = {**LOGIN, "password": "bad"}
    for _ in range(4):
        client.post("/login", json=bad)
    assert client.post("/login", json=LOGIN).status_code == 200
    for _ in range(4):
        assert client.post("/login", json=bad).status_code == 401
    assert client.post("/login", json=LOGIN).status_code == 200


def test_login_locks_after_20_failures_per_ip(client):
    for i in range(20):   # a different email each time, so only the IP limit can trigger
        assert client.post("/login", json={"email": f"x{i}@umbc.edu", "password": "bad"}).status_code == 401
    assert client.post("/login", json={"email": "x99@umbc.edu", "password": "bad"}).status_code == 429


# ---------- sessions ----------

def test_session_token_is_stored_hashed_and_lasts_5_hours(client, db, make_user):
    admin = make_user("ADMIN")
    token = admin.headers["Authorization"].split()[1]
    with db() as s:
        session = s.query(LoginSession).one()
        assert session.token_hash == hash_token(token) != token
        remaining = session.expires_at - datetime.now(timezone.utc)
    assert timedelta(hours=4, minutes=59) < remaining <= timedelta(hours=5)


def test_requests_without_valid_token_are_401(client):
    assert client.get("/users/me").status_code == 401
    assert client.get("/users/me", headers={"Authorization": "Bearer garbage"}).status_code == 401
    assert client.get("/users/me", headers={"Authorization": "Basic abc"}).status_code == 401


def test_expired_session_is_rejected_and_deleted(client, db, make_user):
    user = make_user()
    with db() as s:
        s.query(LoginSession).one().expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        s.commit()
    r = client.get("/users/me", headers=user.headers)
    assert r.status_code == 401 and r.headers["WWW-Authenticate"] == "Bearer"
    with db() as s:
        assert s.query(LoginSession).count() == 0


def test_token_of_a_deleted_user_is_rejected(client, db, make_user):
    user = make_user()
    with db() as s:
        s.delete(s.get(User, user.id))
        s.commit()
    assert client.get("/users/me", headers=user.headers).status_code == 401


def test_logout_revokes_only_that_token(client, make_user):
    user = make_user(email="alice@umbc.edu")
    second = client.post("/login", json={"email": user.email, "password": user.password}).json()["access_token"]
    assert client.post("/logout", headers=user.headers).status_code == 204
    assert client.get("/users/me", headers=user.headers).status_code == 401
    assert client.get("/users/me", headers={"Authorization": f"Bearer {second}"}).status_code == 200


def test_logout_requires_a_token(client):
    assert client.post("/logout").status_code == 401


# ---------- GET /users (admin only) ----------

def test_user_list_is_admin_only(client, make_user):
    assert client.get("/users").status_code == 401
    assert client.get("/users", headers=make_user("VISITOR").headers).status_code == 403
    assert client.get("/users", headers=make_user("STAFF").headers).status_code == 403
    r = client.get("/users", headers=make_user("ADMIN").headers)
    assert r.status_code == 200 and len(r.json()) == 3


def test_user_list_never_exposes_password_hashes(client, make_user):
    rows = client.get("/users", headers=make_user("ADMIN").headers).json()
    assert all(set(row) == {"id", "username", "email", "role"} for row in rows)
