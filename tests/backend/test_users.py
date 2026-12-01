import pytest


def test_me_returns_the_current_user(client, make_user):
    staff = make_user("STAFF", email="s@umbc.edu")
    r = client.get("/users/me", headers=staff.headers)
    assert r.status_code == 200
    assert r.json() == {"id": staff.id, "email": "s@umbc.edu", "role": "STAFF"}


def test_me_requires_login(client):
    assert client.get("/users/me").status_code == 401


@pytest.mark.parametrize("sent", ["staff", "STAFF", "Staff"])
def test_admin_can_set_role_in_any_casing(client, make_user, sent):
    admin, target = make_user("ADMIN"), make_user("VISITOR")
    r = client.patch(f"/users/{target.id}/role", headers=admin.headers, json={"role": sent})
    assert r.status_code == 200
    assert r.json()["role"] == "STAFF"


def test_admin_can_promote_to_admin_and_demote(client, make_user):
    admin, target = make_user("ADMIN"), make_user("STAFF")
    r = client.patch(f"/users/{target.id}/role", headers=admin.headers, json={"role": "admin"})
    assert r.json()["role"] == "admin"
    r = client.patch(f"/users/{target.id}/role", headers=admin.headers, json={"role": "visitor"})
    assert r.json()["role"] == "VISITOR"


def test_role_change_applies_to_the_users_existing_token(client, make_user):
    admin, target = make_user("ADMIN"), make_user("VISITOR")
    assert client.get("/users", headers=target.headers).status_code == 403
    client.patch(f"/users/{target.id}/role", headers=admin.headers, json={"role": "admin"})
    assert client.get("/users", headers=target.headers).status_code == 200
    assert client.get("/users/me", headers=target.headers).json()["role"] == "admin"


def test_invalid_role_is_422(client, make_user):
    admin, target = make_user("ADMIN"), make_user("VISITOR")
    for bad in ("boss", "", None, 5):
        r = client.patch(f"/users/{target.id}/role", headers=admin.headers, json={"role": bad})
        assert r.status_code == 422, bad


def test_admin_cannot_change_own_role(client, make_user):
    admin = make_user("ADMIN")
    r = client.patch(f"/users/{admin.id}/role", headers=admin.headers, json={"role": "visitor"})
    assert r.status_code == 400
    assert client.get("/users/me", headers=admin.headers).json()["role"] == "admin"


def test_unknown_user_is_404(client, make_user):
    admin = make_user("ADMIN")
    assert client.patch("/users/9999/role", headers=admin.headers, json={"role": "staff"}).status_code == 404


def test_only_admins_can_change_roles(client, make_user):
    target = make_user("VISITOR")
    url, body = f"/users/{target.id}/role", {"role": "admin"}
    assert client.patch(url, json=body).status_code == 401
    assert client.patch(url, headers=make_user("VISITOR").headers, json=body).status_code == 403
    assert client.patch(url, headers=make_user("STAFF").headers, json=body).status_code == 403
    # and the target really wasn't promoted
    assert client.get("/users/me", headers=target.headers).json()["role"] == "VISITOR"
