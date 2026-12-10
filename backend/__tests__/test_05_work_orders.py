"""FUNCTION: the admin list of submitted reports (GET /work-orders). Reports have no status to change."""
from datetime import datetime, timedelta, timezone

import pytest

from models import User, WorkOrder

T0 = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)


class TestListing:
    def test_empty(self, client, admin):
        assert client.get("/work-orders", headers=admin.headers).json() == []

    def test_newest_first(self, client, admin, make_order):
        for i in range(3):
            make_order(bmp_name=f"order {i}", created_at=T0 + timedelta(hours=i))
        names = [o["bmp_name"] for o in client.get("/work-orders", headers=admin.headers).json()]
        assert names == ["order 2", "order 1", "order 0"]

    def test_same_timestamp_ties_break_by_newest_id(self, client, admin, make_order):
        first = make_order(created_at=T0)
        second = make_order(created_at=T0)
        ids = [o["id"] for o in client.get("/work-orders", headers=admin.headers).json()]
        assert ids == [second.id, first.id]

    def test_shape_and_submitter_username(self, client, admin, staff, make_order):
        make_order(submitter_id=staff.id)
        order = client.get("/work-orders", headers=admin.headers).json()[0]
        assert set(order) == {"id", "bmp_id", "bmp_name", "filename", "drive_url",
                              "submitted_by", "created_at", "updated_at"}
        assert order["submitted_by"] == "Sam Staff"

    def test_deleted_submitter_shows_as_null(self, client, admin, make_order, db):
        order = make_order(submitter_id=None)   # what ON DELETE SET NULL leaves behind
        assert client.get("/work-orders", headers=admin.headers).json()[0]["submitted_by"] is None

    def test_order_without_a_bmp(self, client, admin, make_order):
        make_order(bmp_id=None, bmp_name=None)
        order = client.get("/work-orders", headers=admin.headers).json()[0]
        assert order["bmp_id"] is None and order["bmp_name"] is None

    @pytest.mark.parametrize("limit,expected", [(2, 2), (1, 1), (0, 1), (-5, 1), (500, 3), (10_000, 3)])
    def test_limit_is_clamped(self, client, admin, make_order, limit, expected):
        for i in range(3):
            make_order(created_at=T0 + timedelta(minutes=i))
        res = client.get(f"/work-orders?limit={limit}", headers=admin.headers)
        assert len(res.json()) == expected

    def test_limit_keeps_the_newest(self, client, admin, make_order):
        for i in range(3):
            make_order(bmp_name=f"order {i}", created_at=T0 + timedelta(minutes=i))
        res = client.get("/work-orders?limit=1", headers=admin.headers)
        assert res.json()[0]["bmp_name"] == "order 2"


class TestNoStatus:
    """Facilities Management asked for reports without a Pending / In progress / Completed status."""

    def test_status_cannot_be_changed(self, client, admin, make_order):
        order = make_order()
        res = client.patch(f"/work-orders/{order.id}", json={"status": "completed"}, headers=admin.headers)
        assert res.status_code == 404     # there is no such route any more
