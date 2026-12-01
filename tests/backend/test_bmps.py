import pytest

BMP = {"tracking_number": "11-SF-0048-02", "name": "Pond A", "facility_type": "Pond",
       "lat": 39.255, "lon": -76.71}


def test_list_is_public_and_starts_empty(client):
    r = client.get("/bmps")
    assert r.status_code == 200 and r.json() == []


def test_admin_creates_a_bmp(client, make_user):
    admin = make_user("ADMIN", username="dana")
    r = client.post("/bmps", headers=admin.headers, json={
        **BMP, "sf_number": "11-SF-0048", "outfall_point": "O-1", "drainage_area": "DA-3", "in_service": "2020-05-01"})
    assert r.status_code == 201
    body = r.json()
    assert body["tracking_number"] == "11-SF-0048-02"
    assert body["in_service"] == "2020-05-01"
    assert body["created_by"] == "dana"
    # public listing shows it too
    assert [b["tracking_number"] for b in client.get("/bmps").json()] == ["11-SF-0048-02"]


def test_only_admins_can_create(client, make_user):
    assert client.post("/bmps", json=BMP).status_code == 401
    assert client.post("/bmps", headers=make_user("VISITOR").headers, json=BMP).status_code == 403
    assert client.post("/bmps", headers=make_user("STAFF").headers, json=BMP).status_code == 403
    assert client.get("/bmps").json() == []


def test_ids_are_trimmed_and_uppercased(client, make_user):
    admin = make_user("ADMIN")
    r = client.post("/bmps", headers=admin.headers,
                    json={**BMP, "tracking_number": " 11-sf-0048-02 ", "sf_number": "11-sf-0048"})
    assert r.status_code == 201
    assert r.json()["tracking_number"] == "11-SF-0048-02" and r.json()["sf_number"] == "11-SF-0048"


def test_blank_optional_fields_become_null(client, make_user):
    admin = make_user("ADMIN")
    r = client.post("/bmps", headers=admin.headers,
                    json={**BMP, "sf_number": "  ", "outfall_point": "  ", "drainage_area": ""})
    assert r.status_code == 201
    assert r.json()["sf_number"] is None and r.json()["outfall_point"] is None and r.json()["drainage_area"] is None


def test_duplicate_tracking_number_is_409(client, make_user):
    admin = make_user("ADMIN")
    assert client.post("/bmps", headers=admin.headers, json=BMP).status_code == 201
    r = client.post("/bmps", headers=admin.headers, json={**BMP, "tracking_number": "11-sf-0048-02"})
    assert r.status_code == 409 and "11-SF-0048-02" in r.json()["detail"]


@pytest.mark.parametrize("change", [
    {"tracking_number": "11-SF-48-02"},
    {"tracking_number": "ABC"},
    {"tracking_number": "11-SF-0048-02-X"},
    {"sf_number": "11-SF-0048-02"},
    {"name": "   "},
    {"facility_type": ""},
    {"name": "x" * 201},
    {"in_service": "not-a-date"},
])
def test_invalid_fields_are_422(client, make_user, change):
    admin = make_user("ADMIN")
    assert client.post("/bmps", headers=admin.headers, json={**BMP, **change}).status_code == 422


@pytest.mark.parametrize("lat,lon", [(40.0, -76.71), (39.2399, -76.71), (39.2701, -76.71),
                                     (39.255, -77.0), (39.255, -76.6899)])
def test_points_outside_campus_are_rejected(client, make_user, lat, lon):
    admin = make_user("ADMIN")
    assert client.post("/bmps", headers=admin.headers, json={**BMP, "lat": lat, "lon": lon}).status_code == 422


def test_campus_boundary_is_inclusive(client, make_user):
    admin = make_user("ADMIN")
    r = client.post("/bmps", headers=admin.headers, json={**BMP, "lat": 39.24, "lon": -76.73})
    assert r.status_code == 201


def test_list_is_sorted_by_tracking_number(client, make_user):
    admin = make_user("ADMIN")
    for number in ("12-SF-0001-1", "11-SF-0001-1", "11-SF-0001-2"):
        client.post("/bmps", headers=admin.headers, json={**BMP, "tracking_number": number})
    assert [b["tracking_number"] for b in client.get("/bmps").json()] == \
        ["11-SF-0001-1", "11-SF-0001-2", "12-SF-0001-1"]


def test_admin_deletes_a_bmp(client, make_user):
    admin = make_user("ADMIN")
    bmp_id = client.post("/bmps", headers=admin.headers, json=BMP).json()["id"]
    assert client.delete(f"/bmps/{bmp_id}", headers=admin.headers).status_code == 204
    assert client.get("/bmps").json() == []
    assert client.delete(f"/bmps/{bmp_id}", headers=admin.headers).status_code == 404


def test_only_admins_can_delete(client, make_user):
    admin = make_user("ADMIN")
    bmp_id = client.post("/bmps", headers=admin.headers, json=BMP).json()["id"]
    assert client.delete(f"/bmps/{bmp_id}").status_code == 401
    assert client.delete(f"/bmps/{bmp_id}", headers=make_user("STAFF").headers).status_code == 403
    assert len(client.get("/bmps").json()) == 1
