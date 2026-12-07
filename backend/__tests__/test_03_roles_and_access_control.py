"""FUNCTION: roles (Admin / Staff / Visitor), role management, and who may call what."""
import pytest

from conftest import BMP_PAYLOAD, REPORT_PAYLOAD
from models import User
from roles import UserRoles


class TestCurrentUser:
    def test_me_returns_id_email_and_role(self, client, staff):
        body = client.get("/users/me", headers=staff.headers).json()
        assert body == {"id": staff.id, "email": "staff@umbc.edu", "role": "STAFF"}


class TestChangingRoles:
    @pytest.mark.parametrize("sent,expected", [
        ("staff", "STAFF"), ("STAFF", "STAFF"), ("Staff", "STAFF"),
        ("admin", "admin"), ("ADMIN", "admin"),
        ("visitor", "VISITOR"), ("VISITOR", "VISITOR"),
    ])
    def test_any_casing_is_accepted(self, client, admin, visitor, db, sent, expected):
        res = client.patch(f"/users/{visitor.id}/role", json={"role": sent}, headers=admin.headers)
        assert res.status_code == 200
        assert res.json()["role"] == expected

    def test_change_is_persisted(self, client, admin, visitor, db):
        client.patch(f"/users/{visitor.id}/role", json={"role": "staff"}, headers=admin.headers)
        db.expire_all()
        assert db.get(User, visitor.id).role == UserRoles.STAFF

    def test_admin_can_demote_another_admin(self, client, admin, account, db):
        other = account("other.admin@umbc.edu", UserRoles.ADMIN)
        res = client.patch(f"/users/{other.id}/role", json={"role": "visitor"}, headers=admin.headers)
        assert res.status_code == 200
        db.expire_all()
        assert db.get(User, other.id).role == UserRoles.VISITOR

    def test_cannot_change_own_role(self, client, admin):
        res = client.patch(f"/users/{admin.id}/role", json={"role": "visitor"}, headers=admin.headers)
        assert res.status_code == 400
        assert "own role" in res.json()["detail"]

    def test_unknown_user_is_404(self, client, admin):
        assert client.patch("/users/9999/role", json={"role": "staff"}, headers=admin.headers).status_code == 404

    @pytest.mark.parametrize("bad", ["superuser", "", None, 5, ["admin"]])
    def test_invalid_role_is_422(self, client, admin, visitor, bad):
        res = client.patch(f"/users/{visitor.id}/role", json={"role": bad}, headers=admin.headers)
        assert res.status_code == 422

    def test_response_exposes_no_password_hash(self, client, admin, visitor):
        res = client.patch(f"/users/{visitor.id}/role", json={"role": "staff"}, headers=admin.headers)
        assert set(res.json()) == {"id", "username", "email", "role"}


# (method, path, body) for every endpoint that needs a login, grouped by the lowest role allowed
ADMIN_ONLY = [
    ("GET", "/users", None),
    ("PATCH", "/users/999/role", {"role": "staff"}),
    ("GET", "/work-orders", None),
    ("PATCH", "/work-orders/999", {"status": "completed"}),
    ("POST", "/bmps", BMP_PAYLOAD),
    ("DELETE", "/bmps/999", None),
]
STAFF_AND_ABOVE = [("POST", "/reports", REPORT_PAYLOAD)]
ANY_LOGIN = [("GET", "/users/me", None), ("POST", "/logout", None)]
PUBLIC = [("GET", "/", None), ("GET", "/bmps", None)]


def call(client, method, path, body, headers=None):
    return client.request(method, path, json=body, headers=headers or {})


@pytest.mark.parametrize("method,path,body", ADMIN_ONLY + STAFF_AND_ABOVE + ANY_LOGIN)
def test_anonymous_requests_are_401(client, drive, method, path, body):
    assert call(client, method, path, body).status_code == 401


@pytest.mark.parametrize("method,path,body", ADMIN_ONLY + STAFF_AND_ABOVE)
def test_visitor_is_forbidden(client, drive, visitor, method, path, body):
    assert call(client, method, path, body, visitor.headers).status_code == 403


@pytest.mark.parametrize("method,path,body", ADMIN_ONLY)
def test_staff_cannot_use_admin_endpoints(client, drive, staff, method, path, body):
    assert call(client, method, path, body, staff.headers).status_code == 403


@pytest.mark.parametrize("method,path,body", ADMIN_ONLY + STAFF_AND_ABOVE + ANY_LOGIN)
def test_admin_is_never_blocked_by_auth(client, drive, admin, method, path, body):
    assert call(client, method, path, body, admin.headers).status_code not in (401, 403)


@pytest.mark.parametrize("method,path,body", STAFF_AND_ABOVE + ANY_LOGIN)
def test_staff_is_never_blocked_by_auth_on_staff_endpoints(client, drive, staff, method, path, body):
    assert call(client, method, path, body, staff.headers).status_code not in (401, 403)


@pytest.mark.parametrize("method,path,body", PUBLIC)
def test_public_endpoints_need_no_login(client, method, path, body):
    assert call(client, method, path, body).status_code == 200


def test_visitor_message_tells_them_how_to_get_access(client, drive, visitor):
    res = client.post("/reports", json=REPORT_PAYLOAD, headers=visitor.headers)
    assert "Only Staff accounts" in res.json()["detail"]
