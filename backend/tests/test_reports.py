import base64
import json
import urllib.error
from unittest.mock import MagicMock, patch

import pytest

from models import WorkOrder

PDF = base64.b64encode(b"%PDF-1.4 fake pdf bytes").decode()
BODY = {"filename": "11-SF-0048-02_2026-12-01.pdf", "pdf": PDF,
        "bmp_id": "11-SF-0048-02", "bmp_name": "Pond A"}
DRIVE_OK = {"ok": True, "id": "file-1", "url": "http://drive.test/file-1"}


def drive(reply):
    """A stand-in for urllib.request.urlopen(...) that returns `reply` (dict or raw bytes)."""
    raw = reply if isinstance(reply, bytes) else json.dumps(reply).encode()
    response = MagicMock()
    response.__enter__.return_value.read.return_value = raw
    return response


def test_anonymous_and_visitors_cannot_upload(client, make_user):
    with patch("urllib.request.urlopen") as urlopen:
        assert client.post("/reports", json=BODY).status_code == 401
        assert client.post("/reports", headers=make_user("VISITOR").headers, json=BODY).status_code == 403
    urlopen.assert_not_called()   # rejected before anything reaches Google


@pytest.mark.parametrize("role", ["STAFF", "ADMIN"])
def test_staff_and_admins_can_upload(client, make_user, db, role):
    user = make_user(role)
    with patch("urllib.request.urlopen", return_value=drive(DRIVE_OK)):
        r = client.post("/reports", headers=user.headers, json=BODY)
    assert r.status_code == 200
    assert r.json()["drive_url"] == DRIVE_OK["url"] and r.json()["drive_file_id"] == "file-1"
    with db() as s:
        order = s.get(WorkOrder, r.json()["work_order_id"])
        assert order.status.value == "pending"
        assert (order.bmp_id, order.bmp_name) == ("11-SF-0048-02", "Pond A")
        assert order.submitted_by == user.id and order.drive_url == DRIVE_OK["url"]


def test_report_without_a_bmp_is_allowed(client, make_user, db):
    staff = make_user("STAFF")
    with patch("urllib.request.urlopen", return_value=drive(DRIVE_OK)):
        r = client.post("/reports", headers=staff.headers, json={"filename": "r.pdf", "pdf": PDF})
    assert r.status_code == 200
    with db() as s:
        assert s.get(WorkOrder, r.json()["work_order_id"]).bmp_id is None


def test_secret_goes_to_google_but_never_back_to_the_browser(client, make_user):
    staff = make_user("STAFF")
    with patch("urllib.request.urlopen", return_value=drive(DRIVE_OK)) as urlopen:
        r = client.post("/reports", headers=staff.headers, json=BODY)
    sent = urlopen.call_args.args[0]
    assert sent.full_url == "http://drive.test/script"
    payload = json.loads(sent.data)
    assert payload["secret"] == "test-secret" and payload["filename"] == BODY["filename"]
    assert "test-secret" not in r.text


def test_invalid_base64_is_400(client, make_user):
    staff = make_user("STAFF")
    r = client.post("/reports", headers=staff.headers, json={**BODY, "pdf": "not base64 !!"})
    assert r.status_code == 400 and r.json()["detail"] == "Invalid PDF data"


def test_valid_base64_that_is_not_a_pdf_is_400(client, make_user):
    staff = make_user("STAFF")
    not_pdf = base64.b64encode(b"<html>hello</html>").decode()
    r = client.post("/reports", headers=staff.headers, json={**BODY, "pdf": not_pdf})
    assert r.status_code == 400 and r.json()["detail"] == "File is not a PDF"


@pytest.mark.parametrize("filename", ["../evil.pdf", "a/b.pdf", "report.txt", "has space.pdf",
                                      ".pdf", "x" * 118 + ".pdf", ""])
def test_bad_filenames_are_422(client, make_user, filename):
    staff = make_user("STAFF")
    r = client.post("/reports", headers=staff.headers, json={**BODY, "filename": filename})
    assert r.status_code == 422


def test_oversized_pdf_is_422(client, make_user):
    staff = make_user("STAFF")
    r = client.post("/reports", headers=staff.headers, json={**BODY, "pdf": "A" * 14_000_001})
    assert r.status_code == 422


def test_unconfigured_drive_is_500(client, make_user, monkeypatch):
    staff = make_user("STAFF")
    monkeypatch.setattr("main.APPS_SCRIPT_SECRET", None)
    assert client.post("/reports", headers=staff.headers, json=BODY).status_code == 500


@pytest.mark.parametrize("failure", [
    {"side_effect": urllib.error.URLError("down")},
    {"side_effect": TimeoutError()},
    {"return_value": drive(b"<html>Google error page</html>")},
    {"return_value": drive({"ok": False, "error": "bad secret"})},
], ids=["unreachable", "timeout", "non-json-reply", "drive-rejected"])
def test_drive_failures_are_502_and_leave_no_work_order(client, make_user, db, failure):
    staff = make_user("STAFF")
    with patch("urllib.request.urlopen", **failure):
        r = client.post("/reports", headers=staff.headers, json=BODY)
    assert r.status_code == 502
    with db() as s:
        assert s.query(WorkOrder).count() == 0


@pytest.mark.xfail(reason="main.py reads result['url'] unguarded, so an ok reply without a url is a 500; "
                          "a 502 would be more accurate")
def test_drive_ok_without_url_is_502(client, make_user):
    staff = make_user("STAFF")
    with patch("urllib.request.urlopen", return_value=drive({"ok": True, "id": "file-1"})):
        r = client.post("/reports", headers=staff.headers, json=BODY)
    assert r.status_code == 502
