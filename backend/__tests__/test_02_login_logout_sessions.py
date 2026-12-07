"""FUNCTION: logging in, session tokens, logging out, and the brute-force limits on /login."""
import hashlib
from datetime import datetime, timedelta, timezone

import main
from models import LoginSession
from roles import UserRoles
from security import DUMMY_HASH

PASSWORD = "password123"


def login(client, email="user@umbc.edu", password=PASSWORD):
    return client.post("/login", json={"email": email, "password": password})


class TestLogin:
    def test_success_returns_token_username_and_role(self, client, make_user):
        make_user(username="Una User")
        res = login(client)
        assert res.status_code == 200
        body = res.json()
        assert body["token_type"] == "bearer"
        assert body["username"] == "Una User"
        assert body["role"] == "VISITOR"
        assert len(body["access_token"]) >= 32

    def test_role_values_for_each_role(self, client, make_user):
        make_user("a@umbc.edu", role=UserRoles.ADMIN)
        make_user("s@umbc.edu", role=UserRoles.STAFF)
        assert login(client, "a@umbc.edu").json()["role"] == "admin"
        assert login(client, "s@umbc.edu").json()["role"] == "STAFF"

    def test_email_is_case_and_whitespace_insensitive(self, client, make_user):
        make_user("jane@umbc.edu")
        assert login(client, "  JANE@Umbc.EDU ").status_code == 200

    def test_older_account_with_non_umbc_email_can_still_log_in(self, client, make_user):
        make_user("old.timer@gmail.com")
        assert login(client, "old.timer@gmail.com").status_code == 200

    def test_older_account_with_mixed_case_stored_email(self, client, make_user):
        make_user("Jane@UMBC.edu")
        assert login(client, "jane@umbc.edu").status_code == 200

    def test_wrong_password_and_unknown_email_look_identical(self, client, make_user):
        make_user()
        wrong_pw = login(client, password="not-the-password")
        unknown = login(client, email="nobody@umbc.edu")
        assert wrong_pw.status_code == unknown.status_code == 401
        assert wrong_pw.json() == unknown.json() == {"detail": "Invalid email or password"}

    def test_unknown_email_still_burns_a_password_hash(self, client, monkeypatch):
        """Keeps response times equal so response timing can't reveal which emails exist."""
        seen = []
        real = main.verify_password
        monkeypatch.setattr(main, "verify_password", lambda p, h: (seen.append(h), real(p, h))[1])
        login(client, email="nobody@umbc.edu")
        assert seen == [DUMMY_HASH]

    def test_missing_or_oversized_fields_are_422(self, client):
        assert client.post("/login", json={"email": "a@umbc.edu"}).status_code == 422
        assert login(client, email="a" * 255).status_code == 422
        assert login(client, password="p" * 129).status_code == 422


class TestSessionTokens:
    def test_token_is_stored_hashed_with_five_hour_expiry(self, client, make_user, db):
        make_user()
        token = login(client).json()["access_token"]
        row = db.query(LoginSession).one()
        assert row.token_hash == hashlib.sha256(token.encode()).hexdigest()
        assert row.token_hash != token
        remaining = row.expires_at - datetime.now(timezone.utc)
        assert timedelta(hours=4, minutes=55) < remaining <= timedelta(hours=5)

    def test_every_login_gets_its_own_token(self, client, make_user):
        make_user()
        assert login(client).json()["access_token"] != login(client).json()["access_token"]

    def test_token_authenticates_requests(self, client, make_user):
        make_user()
        token = login(client).json()["access_token"]
        res = client.get("/users/me", headers={"Authorization": f"Bearer {token}"})
        assert res.status_code == 200
        assert res.json()["email"] == "user@umbc.edu"

    def test_no_token_is_401(self, client):
        assert client.get("/users/me").status_code == 401

    def test_garbage_token_is_401_with_bearer_challenge(self, client):
        res = client.get("/users/me", headers={"Authorization": "Bearer nonsense"})
        assert res.status_code == 401
        assert res.headers["WWW-Authenticate"] == "Bearer"

    def test_expired_token_is_rejected_and_cleaned_up(self, client, visitor, db):
        db.query(LoginSession).update({"expires_at": datetime.now(timezone.utc) - timedelta(seconds=1)})
        db.commit()
        assert client.get("/users/me", headers=visitor.headers).status_code == 401
        assert db.query(LoginSession).count() == 0

    def test_token_of_a_deleted_user_is_rejected(self, client, visitor, db):
        from models import User
        db.query(User).filter(User.id == visitor.id).delete()
        db.commit()
        assert client.get("/users/me", headers=visitor.headers).status_code == 401

    def test_role_change_applies_to_existing_tokens_immediately(self, client, admin, visitor):
        assert client.get("/work-orders", headers=visitor.headers).status_code == 403
        client.patch(f"/users/{visitor.id}/role", json={"role": "admin"}, headers=admin.headers)
        assert client.get("/work-orders", headers=visitor.headers).status_code == 200


class TestLogout:
    def test_logout_revokes_the_token(self, client, visitor):
        assert client.post("/logout", headers=visitor.headers).status_code == 204
        assert client.get("/users/me", headers=visitor.headers).status_code == 401

    def test_logout_only_revokes_that_session(self, client, make_user):
        make_user()
        t1 = login(client).json()["access_token"]
        t2 = login(client).json()["access_token"]
        client.post("/logout", headers={"Authorization": f"Bearer {t1}"})
        assert client.get("/users/me", headers={"Authorization": f"Bearer {t1}"}).status_code == 401
        assert client.get("/users/me", headers={"Authorization": f"Bearer {t2}"}).status_code == 200

    def test_logout_requires_a_token(self, client):
        assert client.post("/logout").status_code == 401

    def test_second_logout_with_same_token_is_401(self, client, visitor):
        client.post("/logout", headers=visitor.headers)
        assert client.post("/logout", headers=visitor.headers).status_code == 401


class TestLoginRateLimits:
    def test_five_failures_lock_the_account_even_for_the_right_password(self, client, make_user):
        make_user()
        for _ in range(5):
            assert login(client, password="wrong-password").status_code == 401
        res = login(client)   # correct password, but the account is locked
        assert res.status_code == 429
        assert "Too many attempts" in res.json()["detail"]
        assert int(res.headers["Retry-After"]) > 0

    def test_lock_is_per_account(self, client, make_user):
        make_user("locked@umbc.edu")
        make_user("other@umbc.edu")
        for _ in range(5):
            login(client, "locked@umbc.edu", "wrong-password")
        assert login(client, "other@umbc.edu").status_code == 200

    def test_successful_login_resets_the_account_counter(self, client, make_user):
        make_user()
        for _ in range(4):
            login(client, password="wrong-password")
        assert login(client).status_code == 200
        for _ in range(4):
            assert login(client, password="wrong-password").status_code == 401
        assert login(client).status_code == 200

    def test_twenty_failures_from_one_ip_block_everyone_on_that_ip(self, client, make_user):
        make_user("real@umbc.edu")
        for i in range(20):
            assert login(client, f"ghost{i}@umbc.edu", "wrong-password").status_code == 401
        assert login(client, "real@umbc.edu").status_code == 429
