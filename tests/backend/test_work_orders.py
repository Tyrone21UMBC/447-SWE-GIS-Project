from datetime import datetime, timedelta, timezone

import pytest

from models import User, WorkOrder

T0 = datetime(2026, 1, 1, tzinfo=timezone.utc)


@pytest.fixture
def add_order(db):
    """Insert a work order directly; `minutes` sets created_at so ordering is predictable."""
    def add(submitted_by=None, minutes=0):
        with db() as s:
            order = WorkOrder(bmp_id="11-SF-0048-02", bmp_name="Pond A", filename="r.pdf",
                              drive_url="http://drive.test/1", submitted_by=submitted_by,
                              created_at=T0 + timedelta(minutes=minutes))
            s.add(order)
            s.commit()
            return order.id
    return add


def test_list_is_admin_only(client, make_user):
    assert client.get("/work-orders").status_code == 401
    assert client.get("/work-orders", headers=make_user("VISITOR").headers).status_code == 403
    assert client.get("/work-orders", headers=make_user("STAFF").headers).status_code == 403
    assert client.get("/work-orders", headers=make_user("ADMIN").headers).json() == []


def test_list_is_newest_first(client, make_user, add_order):
    admin = make_user("ADMIN")
    oldest, newest, middle = add_order(minutes=0), add_order(minutes=10), add_order(minutes=5)
    ids = [o["id"] for o in client.get("/work-orders", headers=admin.headers).json()]
    assert ids == [newest, middle, oldest]


def test_list_limit_is_clamped(client, make_user, add_order):
    admin = make_user("ADMIN")
    for i in range(3):
        add_order(minutes=i)
    get = lambda n: client.get(f"/work-orders?limit={n}", headers=admin.headers).json()
    assert len(get(2)) == 2
    assert len(get(0)) == 1       # clamped up to 1
    assert len(get(-5)) == 1
    assert len(get(100000)) == 3  # clamped down to 500, there are only 3


def test_new_orders_start_pending_and_show_the_submitter(client, make_user, add_order):
    admin, staff = make_user("ADMIN"), make_user("STAFF", username="sam")
    add_order(submitted_by=staff.id)
    order = client.get("/work-orders", headers=admin.headers).json()[0]
    assert order["status"] == "pending" and order["submitted_by"] == "sam"


def test_submitter_is_null_when_the_user_is_gone(client, make_user, add_order, db):
    admin, staff = make_user("ADMIN"), make_user("STAFF")
    add_order(submitted_by=staff.id)
    with db() as s:   # production nulls the column (ON DELETE SET NULL); SQLite doesn't enforce FKs
        s.query(WorkOrder).update({"submitted_by": None})
        s.delete(s.get(User, staff.id))
        s.commit()
    assert client.get("/work-orders", headers=admin.headers).json()[0]["submitted_by"] is None


@pytest.mark.parametrize("new_status", ["in_progress", "completed", "pending"])
def test_admin_updates_status(client, make_user, add_order, new_status):
    admin = make_user("ADMIN")
    order_id = add_order()
    before = client.get("/work-orders", headers=admin.headers).json()[0]
    r = client.patch(f"/work-orders/{order_id}", headers=admin.headers, json={"status": new_status})
    assert r.status_code == 200
    assert r.json()["status"] == new_status
    assert r.json()["updated_at"] != before["updated_at"]
    assert r.json()["created_at"] == before["created_at"]


def test_invalid_status_is_422_and_changes_nothing(client, make_user, add_order):
    admin = make_user("ADMIN")
    order_id = add_order()
    for bad in ("done", "IN_PROGRESS", "", None):
        r = client.patch(f"/work-orders/{order_id}", headers=admin.headers, json={"status": bad})
        assert r.status_code == 422, bad
    assert client.get("/work-orders", headers=admin.headers).json()[0]["status"] == "pending"


def test_unknown_order_is_404(client, make_user):
    admin = make_user("ADMIN")
    assert client.patch("/work-orders/9999", headers=admin.headers, json={"status": "completed"}).status_code == 404


def test_only_admins_can_update_status(client, make_user, add_order):
    order_id = add_order()
    body = {"status": "completed"}
    assert client.patch(f"/work-orders/{order_id}", json=body).status_code == 401
    assert client.patch(f"/work-orders/{order_id}", headers=make_user("STAFF").headers, json=body).status_code == 403
    admin = make_user("ADMIN")
    assert client.get("/work-orders", headers=admin.headers).json()[0]["status"] == "pending"
