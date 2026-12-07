"""FUNCTION: BMPs added in the app by admins (GET/POST/DELETE /bmps)."""
import pytest

from conftest import BMP_PAYLOAD
from models import Bmp


def create(client, headers, **overrides):
    return client.post("/bmps", json={**BMP_PAYLOAD, **overrides}, headers=headers)


class TestListing:
    def test_is_public_and_empty_at_first(self, client):
        assert client.get("/bmps").json() == []

    def test_sorted_by_tracking_number_with_creator_name(self, client, admin, make_bmp):
        make_bmp("12-AB-0003-1", "C", created_by=admin.id)
        make_bmp("12-AB-0001-1", "A")
        make_bmp("12-AB-0002-1", "B")
        res = client.get("/bmps").json()
        assert [b["tracking_number"] for b in res] == ["12-AB-0001-1", "12-AB-0002-1", "12-AB-0003-1"]
        assert res[2]["created_by"] == "Ada Admin"
        assert res[0]["created_by"] is None


class TestCreate:
    def test_creates_and_returns_the_bmp(self, client, admin, db):
        res = create(client, admin.headers, sf_number="12-AB-0001", outfall_point="OF-1",
                     drainage_area="DA-1", in_service="2020-05-01")
        assert res.status_code == 201
        body = res.json()
        assert body["tracking_number"] == "12-AB-0001-1"
        assert body["sf_number"] == "12-AB-0001"
        assert body["in_service"] == "2020-05-01"
        assert body["created_by"] == "Ada Admin"
        assert db.query(Bmp).count() == 1

    def test_new_bmp_shows_up_in_the_public_list(self, client, admin):
        create(client, admin.headers)
        assert [b["name"] for b in client.get("/bmps").json()] == ["North Pond"]

    def test_ids_are_trimmed_and_upper_cased(self, client, admin):
        res = create(client, admin.headers, tracking_number="  12-ab-0001-1a ", sf_number=" 12-ab-0001 ")
        assert res.status_code == 201
        assert res.json()["tracking_number"] == "12-AB-0001-1A"
        assert res.json()["sf_number"] == "12-AB-0001"

    def test_blank_optional_fields_become_null(self, client, admin):
        res = create(client, admin.headers, sf_number="", outfall_point="   ", drainage_area="")
        assert res.status_code == 201
        body = res.json()
        assert body["sf_number"] is None and body["outfall_point"] is None and body["drainage_area"] is None

    def test_text_fields_are_trimmed(self, client, admin):
        assert create(client, admin.headers, name="  Pond  ").json()["name"] == "Pond"

    @pytest.mark.parametrize("tracking", ["1-AB-0001-1", "12-A-0001-1", "12-AB-001-1", "12-AB-0001",
                                          "12-AB-0001-123", "12-AB-0001-1AB", "hello", ""])
    def test_bad_tracking_numbers(self, client, admin, tracking):
        assert create(client, admin.headers, tracking_number=tracking).status_code == 422

    @pytest.mark.parametrize("tracking", ["12-AB-0001-1", "12-AB-0001-12", "12-AB-0001-1A"])
    def test_good_tracking_numbers(self, client, admin, tracking):
        assert create(client, admin.headers, tracking_number=tracking).status_code == 201

    @pytest.mark.parametrize("sf", ["12-AB-0001-1", "1-AB-0001", "nope"])
    def test_bad_sf_numbers(self, client, admin, sf):
        assert create(client, admin.headers, sf_number=sf).status_code == 422

    @pytest.mark.parametrize("lat,lon,ok", [
        (39.24, -76.73, True), (39.27, -76.69, True),      # the corners of the allowed box
        (39.2399, -76.71, False), (39.2701, -76.71, False),
        (39.255, -76.7301, False), (39.255, -76.6899, False),
        (-76.71, 39.255, False),                            # latitude and longitude swapped
        (0, 0, False),
    ])
    def test_coordinates_must_be_on_campus(self, client, admin, lat, lon, ok):
        assert (create(client, admin.headers, lat=lat, lon=lon).status_code == 201) is ok

    @pytest.mark.parametrize("field,value", [("name", ""), ("name", "   "), ("name", "x" * 201),
                                              ("facility_type", ""), ("facility_type", "x" * 101),
                                              ("outfall_point", "x" * 21), ("drainage_area", "x" * 21),
                                              ("in_service", "not-a-date"), ("lat", "abc")])
    def test_other_field_validation(self, client, admin, field, value):
        assert create(client, admin.headers, **{field: value}).status_code == 422

    @pytest.mark.parametrize("missing", ["tracking_number", "name", "facility_type", "lat", "lon"])
    def test_required_fields(self, client, admin, missing):
        payload = {k: v for k, v in BMP_PAYLOAD.items() if k != missing}
        assert client.post("/bmps", json=payload, headers=admin.headers).status_code == 422

    def test_duplicate_tracking_number_is_409(self, client, admin):
        create(client, admin.headers)
        res = create(client, admin.headers, name="Another")
        assert res.status_code == 409
        assert "12-AB-0001-1" in res.json()["detail"]

    def test_duplicate_is_detected_after_normalisation(self, client, admin):
        create(client, admin.headers)
        assert create(client, admin.headers, tracking_number="12-ab-0001-1").status_code == 409


class TestDelete:
    def test_removes_the_bmp(self, client, admin, make_bmp, db):
        bmp = make_bmp()
        assert client.delete(f"/bmps/{bmp.id}", headers=admin.headers).status_code == 204
        assert db.query(Bmp).count() == 0
        assert client.get("/bmps").json() == []

    def test_unknown_id_is_404(self, client, admin):
        res = client.delete("/bmps/9999", headers=admin.headers)
        assert (res.status_code, res.json()["detail"]) == (404, "BMP not found")

    def test_only_the_named_bmp_is_removed(self, client, admin, make_bmp):
        keep, drop = make_bmp("12-AB-0001-1"), make_bmp("12-AB-0002-1")
        client.delete(f"/bmps/{drop.id}", headers=admin.headers)
        assert [b["id"] for b in client.get("/bmps").json()] == [keep.id]

    def test_tracking_number_can_be_reused_after_delete(self, client, admin):
        first = create(client, admin.headers).json()
        client.delete(f"/bmps/{first['id']}", headers=admin.headers)
        assert create(client, admin.headers).status_code == 201
