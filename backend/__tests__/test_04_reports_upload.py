"""FUNCTION: submitting an inspection report (POST /reports) -> Google Drive -> work order."""
import json

import main
import pytest
from fastapi.testclient import TestClient
from urllib.error import URLError

from conftest import REPORT_PAYLOAD, pdf_b64
from models import WorkOrder
from statuses import WorkOrderStatus


def submit(client, headers, **overrides):
    return client.post("/reports", json={**REPORT_PAYLOAD, **overrides}, headers=headers)


class TestSuccessfulUpload:
    def test_returns_drive_details_and_work_order_id(self, client, staff, drive):
        res = submit(client, staff.headers)
        assert res.status_code == 200
        body = res.json()
        assert body["message"] == "Report saved"
        assert body["drive_file_id"] == "file-123"
        assert body["drive_url"] == "https://drive.example/file-123"
        assert isinstance(body["work_order_id"], int)

    def test_opens_a_pending_work_order_for_the_submitter(self, client, staff, drive, db):
        submit(client, staff.headers)
        order = db.query(WorkOrder).one()
        assert order.status == WorkOrderStatus.PENDING
        assert order.submitted_by == staff.id
        assert (order.bmp_id, order.bmp_name) == ("12-AB-0001-1", "North Pond")
        assert order.filename == "inspection.pdf"
        assert order.drive_url == "https://drive.example/file-123"

    def test_admin_can_submit_too(self, client, admin, drive):
        assert submit(client, admin.headers).status_code == 200

    def test_bmp_fields_are_optional(self, client, staff, drive, db):
        res = client.post("/reports", json={"filename": "x.pdf", "pdf": pdf_b64()}, headers=staff.headers)
        assert res.status_code == 200
        order = db.query(WorkOrder).one()
        assert order.bmp_id is None and order.bmp_name is None

    def test_apps_script_receives_secret_filename_and_pdf(self, client, staff, drive):
        submit(client, staff.headers)
        request, timeout = drive.calls[0]
        assert request.full_url == "https://script.example.test/exec"
        assert request.get_header("Content-type") == "application/json"
        sent = json.loads(request.data)
        assert sent == {"secret": "test-secret", "filename": "inspection.pdf", "pdf": REPORT_PAYLOAD["pdf"]}
        assert timeout == 60

    def test_secret_is_never_sent_back_to_the_browser(self, client, staff, drive):
        assert "test-secret" not in submit(client, staff.headers).text


class TestPayloadValidation:
    @pytest.mark.parametrize("filename", [
        "../../etc/passwd.pdf", "report.txt", "report", "my report.pdf", "a/b.pdf", ".pdf", "x" * 121 + ".pdf",
    ])
    def test_bad_filenames_are_422(self, client, staff, drive, filename):
        assert submit(client, staff.headers, filename=filename).status_code == 422
        assert drive.calls == []

    @pytest.mark.parametrize("filename", ["report.pdf", "BMP_12-AB-0001-1.v2.pdf", "x" * 120 + ".pdf"])
    def test_good_filenames(self, client, staff, drive, filename):
        assert submit(client, staff.headers, filename=filename).status_code == 200

    def test_invalid_base64_is_400(self, client, staff, drive):
        res = submit(client, staff.headers, pdf="***not base64***")
        assert res.status_code == 400
        assert res.json()["detail"] == "Invalid PDF data"
        assert drive.calls == []

    def test_non_pdf_content_is_400(self, client, staff, drive):
        res = submit(client, staff.headers, pdf=pdf_b64(b"<html>definitely not a pdf</html>"))
        assert res.status_code == 400
        assert res.json()["detail"] == "File is not a PDF"
        assert drive.calls == []

    def test_oversized_payload_is_422(self, client, staff, drive):
        assert submit(client, staff.headers, pdf="A" * 14_000_001).status_code == 422

    def test_bmp_id_and_name_length_limits(self, client, staff, drive):
        assert submit(client, staff.headers, bmp_id="x" * 41).status_code == 422
        assert submit(client, staff.headers, bmp_name="x" * 201).status_code == 422


class TestUpstreamFailures:
    """Whatever goes wrong with Drive, the user gets a clear error and no work order exists."""

    def test_not_configured_is_500(self, client, staff, drive, monkeypatch, db):
        monkeypatch.delenv("APPS_SCRIPT_URL", raising=False)
        res = submit(client, staff.headers)
        assert (res.status_code, res.json()["detail"]) == (500, "Report upload is not configured")

    def test_secret_missing_is_500(self, client, staff, drive, monkeypatch):
        monkeypatch.delenv("APPS_SCRIPT_SECRET", raising=False)
        assert submit(client, staff.headers).status_code == 500

    @pytest.mark.parametrize("error", [URLError("down"), TimeoutError()])
    def test_unreachable_is_502(self, client, staff, drive, db, error):
        drive.error = error
        res = submit(client, staff.headers)
        assert (res.status_code, res.json()["detail"]) == (502, "Could not reach Google Drive")
        assert db.query(WorkOrder).count() == 0

    def test_non_json_reply_is_502(self, client, staff, drive, db):
        drive.response = b"<html>Google error page</html>"
        assert submit(client, staff.headers).status_code == 502
        assert db.query(WorkOrder).count() == 0

    def test_ok_false_is_502(self, client, staff, drive, db):
        drive.response = {"ok": False, "error": "bad secret"}
        res = submit(client, staff.headers)
        assert (res.status_code, res.json()["detail"]) == (502, "Google Drive rejected the report")
        assert db.query(WorkOrder).count() == 0

    @pytest.mark.xfail(reason="Known gap: main.py reads result['url'] / result['id'] without checking they exist, "
                              "so an ok:true reply without them is an unhandled KeyError (500) instead of a 502.",
                       strict=False)
    def test_ok_true_without_url_should_be_502(self, staff, drive, db):
        drive.response = {"ok": True}
        res = TestClient(main.app, raise_server_exceptions=False).post(
            "/reports", json=REPORT_PAYLOAD, headers=staff.headers)
        assert res.status_code == 502
