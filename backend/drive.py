# Sends report PDFs to the Google Apps Script web app that saves them in Google Drive.
# Its address and shared secret come from the app settings (saved by an admin on the
# Admin page, in the shared database, so every teammate's backend has them), or else
# from this machine's .env (APPS_SCRIPT_URL, APPS_SCRIPT_SECRET).
import json
import os
import urllib.error
import urllib.request
from datetime import datetime

from fastapi import HTTPException
from sqlalchemy.orm import Session

from models import Setting

URL_KEY = "apps_script_url"
SECRET_KEY = "apps_script_secret"
FOLDER_KEY = "reports_folder_url"

NOT_SET_UP = "Report delivery isn't set up yet. An admin can connect Google Drive on the Admin page."


def get_setting(db: Session, key: str) -> str | None:
    row = db.get(Setting, key)
    return row.value if row else None


def env_config() -> tuple[str | None, str | None]:
    return os.getenv("APPS_SCRIPT_URL"), os.getenv("APPS_SCRIPT_SECRET")


def drive_config(db: Session) -> tuple[str | None, str | None, str | None]:
    """(url, secret, source): source is "app", "env", or None when not set up.
    The URL and secret always come as a pair from the same place."""
    url, secret = get_setting(db, URL_KEY), get_setting(db, SECRET_KEY)
    if url and secret:
        return url, secret, "app"
    url, secret = env_config()
    if url and secret:
        return url, secret, "env"
    return None, None, None


def send_pdf(db: Session, filename: str, pdf_base64: str) -> dict:
    """Saves the PDF in Drive and returns the script's reply ({"id", "url"})."""
    url, secret, _ = drive_config(db)
    if not url:
        raise HTTPException(status_code=503, detail=NOT_SET_UP)

    # The secret stays here on the server; the browser never sees it
    body = json.dumps({"secret": secret, "filename": filename, "pdf": pdf_base64})
    request = urllib.request.Request(url, body.encode(), {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=60) as res:
            result = json.loads(res.read())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        raise HTTPException(status_code=502, detail="Could not reach Google Drive")

    if not result.get("ok"):
        raise HTTPException(status_code=502, detail="Google Drive rejected the report. Check the script's secret on the Admin page.")
    return result


def test_pdf() -> bytes:
    """A one-page PDF saying it's a connection test, for the Admin page's test button."""
    text = f"Connection test from the UMBC Facilities Management app, {datetime.now():%b %d, %Y %I:%M %p}"
    stream = f"BT /F1 14 Tf 72 720 Td ({text}) Tj ET".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf += b"%d 0 obj\n" % i + obj + b"\nendobj\n"
    xref = len(pdf)
    pdf += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    pdf += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    pdf += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    return bytes(pdf)
