"""FUNCTION: account registration (POST /users) and the admin user list (GET /users)."""
import pytest
from sqlalchemy.exc import IntegrityError

from models import User
from roles import UserRoles

VALID = {"username": "Jane Doe", "email": "jane@umbc.edu", "password": "password123"}


def signup(client, **overrides):
    return client.post("/users", json={**VALID, **overrides})


class TestSuccessfulSignup:
    def test_creates_account(self, client, db):
        res = signup(client)
        assert res.status_code == 200
        body = res.json()
        assert body["message"] == "User created successfully!"
        assert body["username"] == "Jane Doe"
        assert db.get(User, body["user_id"]).email == "jane@umbc.edu"

    def test_password_is_hashed_and_never_returned(self, client, db):
        res = signup(client)
        assert "password" not in res.text.lower().replace("message", "")
        stored = db.query(User).one()
        assert stored.hashed_password != VALID["password"]
        assert stored.hashed_password.startswith("$argon2")

    def test_new_accounts_are_visitors(self, client, db):
        signup(client)
        assert db.query(User).one().role == UserRoles.VISITOR

    def test_client_cannot_choose_own_role(self, client, db):
        signup(client, role="admin")
        assert db.query(User).one().role == UserRoles.VISITOR

    def test_email_is_stored_lowercase(self, client, db):
        signup(client, email="Jane.Doe@UMBC.EDU")
        assert db.query(User).one().email == "jane.doe@umbc.edu"

    def test_username_is_trimmed(self, client, db):
        signup(client, username="   Jane Doe  ")
        assert db.query(User).one().username == "Jane Doe"


class TestEmailRules:
    @pytest.mark.parametrize("email", [
        "jane@gmail.com",
        "jane@umbc.edu.example.com",      # must check the END of the address
        "jane@notumbc.edu",
        "jane@mail.umbc.edu",
        "not-an-email",
        "",
    ])
    def test_rejects_non_umbc_or_malformed(self, client, db, email):
        assert signup(client, email=email).status_code == 422
        assert db.query(User).count() == 0

    def test_duplicate_email_is_409(self, client):
        assert signup(client).status_code == 200
        res = signup(client)
        assert res.status_code == 409
        assert res.json()["detail"] == "An account with this email already exists"

    def test_duplicate_ignores_case(self, client):
        signup(client, email="jane@umbc.edu")
        assert signup(client, email="JANE@umbc.edu").status_code == 409

    def test_duplicate_of_older_mixed_case_account(self, client, make_user):
        make_user(email="Jane@UMBC.edu")   # older databases may hold mixed-case emails
        assert signup(client, email="jane@umbc.edu").status_code == 409

    def test_database_enforces_unique_email_ignoring_case(self, db):
        """The backstop for two sign-ups racing past the application-level check."""
        db.add(User(username="a", email="Dup@umbc.edu", hashed_password="x"))
        db.commit()
        db.add(User(username="b", email="dup@umbc.edu", hashed_password="x"))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()


class TestFieldValidation:
    @pytest.mark.parametrize("password,ok", [("a" * 7, False), ("a" * 8, True), ("a" * 128, True), ("a" * 129, False)])
    def test_password_length_boundaries(self, client, password, ok):
        assert (signup(client, password=password).status_code == 200) is ok

    @pytest.mark.parametrize("username,ok", [("", False), ("   ", False), ("A", True), ("a" * 50, True), ("a" * 51, False)])
    def test_username_length_boundaries(self, client, username, ok):
        assert (signup(client, username=username).status_code == 200) is ok

    @pytest.mark.parametrize("missing", ["username", "email", "password"])
    def test_missing_field(self, client, missing):
        payload = {k: v for k, v in VALID.items() if k != missing}
        assert client.post("/users", json=payload).status_code == 422

    def test_validation_error_names_its_field(self, client):
        """Register.tsx reads detail[0].loc[-1] to place the message under the right input."""
        detail = signup(client, email="jane@gmail.com").json()["detail"]
        assert detail[0]["loc"][-1] == "email"
        assert "umbc.edu" in detail[0]["msg"]


class TestSignupRateLimit:
    def test_eleventh_signup_from_one_ip_is_429(self, client):
        for i in range(10):
            assert signup(client, email=f"user{i}@umbc.edu").status_code == 200
        res = signup(client, email="user11@umbc.edu")
        assert res.status_code == 429
        assert "Too many attempts" in res.json()["detail"]
        assert int(res.headers["Retry-After"]) > 0

    def test_invalid_requests_do_not_use_up_the_allowance(self, client):
        for _ in range(15):
            assert signup(client, email="bad").status_code == 422
        assert signup(client).status_code == 200


class TestUserList:
    def test_admin_sees_all_users_without_password_hashes(self, client, admin, visitor):
        res = client.get("/users", headers=admin.headers)
        assert res.status_code == 200
        users = res.json()
        assert {u["email"] for u in users} == {"admin@umbc.edu", "visitor@umbc.edu"}
        assert all(set(u) == {"id", "username", "email", "role"} for u in users)

    def test_roles_are_serialized_by_value(self, client, admin, staff, visitor):
        roles = {u["email"]: u["role"] for u in client.get("/users", headers=admin.headers).json()}
        # The enum values are inconsistently cased; the frontend lower-cases them (toRole)
        assert roles == {"admin@umbc.edu": "admin", "staff@umbc.edu": "STAFF", "visitor@umbc.edu": "VISITOR"}
