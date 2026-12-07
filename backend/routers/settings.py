import base64
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from database import get_db
from drive import FOLDER_KEY, SECRET_KEY, URL_KEY, drive_config, env_config, get_setting, send_pdf, test_pdf
from models import Setting, User
from schema import ReportDeliveryUpdate
from security import require_admin, require_staff

router = APIRouter(
    prefix="/settings",
    tags=["Settings"]
)


def mask(url: str) -> str:
    """Enough of the script's address to recognise it, not enough to use it."""
    prefix = "https://script.google.com/macros/s/"
    deployment = url.removeprefix(prefix).removesuffix("/exec")
    return f"{prefix}{deployment[:6]}…{deployment[-4:]}/exec" if len(deployment) > 12 else f"{prefix}…/exec"


def save(db: Session, key: str, value: str | None, admin: User):
    row = db.get(Setting, key)
    if value is None:
        if row:
            db.delete(row)
        return
    if row:
        row.value, row.updated_by, row.updated_at = value, admin.id, datetime.now(timezone.utc)
    else:
        db.add(Setting(key=key, value=value, updated_by=admin.id))


# For the Admin page. Never returns the secret, and only a masked script address.
@router.get("/report-delivery")
def report_delivery(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    url, _, source = drive_config(db)
    env_url, env_secret = env_config()
    row = db.get(Setting, URL_KEY)
    return {
        "source": source,                                   # "app", "env", or None
        "url_preview": mask(url) if url else None,
        "folder_url": get_setting(db, FOLDER_KEY),
        # This backend has the settings in its .env, so an admin here can share them in one click
        "env_available": bool(env_url and env_secret),
        "updated_by": row.updater.username if row and row.updater else None,
        "updated_at": row.updated_at if row else None,
    }


@router.put("/report-delivery")
def update_report_delivery(update: ReportDeliveryUpdate, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    url = update.url or get_setting(db, URL_KEY)
    secret = update.secret or get_setting(db, SECRET_KEY)
    if (update.url or update.secret) and not (url and secret):
        raise HTTPException(status_code=400, detail="Enter both the script URL and its secret.")
    if update.url:
        save(db, URL_KEY, update.url, admin)
    if update.secret:
        save(db, SECRET_KEY, update.secret, admin)
    if update.folder_url is not None:
        save(db, FOLDER_KEY, update.folder_url or None, admin)
    db.commit()
    return report_delivery(db, admin)


# Copies this backend's .env settings into the shared app settings for the whole team
@router.post("/report-delivery/share-env")
def share_env(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    env_url, env_secret = env_config()
    if not (env_url and env_secret):
        raise HTTPException(status_code=400, detail="This server's .env has no APPS_SCRIPT_URL and APPS_SCRIPT_SECRET to share.")
    save(db, URL_KEY, env_url, admin)
    save(db, SECRET_KEY, env_secret, admin)
    db.commit()
    return report_delivery(db, admin)


# Saves a one-page test PDF in Drive, to check the settings end to end. No work order is made.
@router.post("/report-delivery/test")
def test_delivery(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    filename = f"connection-test_{datetime.now():%Y-%m-%d_%H%M%S}.pdf"
    result = send_pdf(db, filename, base64.b64encode(test_pdf()).decode())
    return {"filename": filename, "drive_url": result["url"]}


# For the checklist page: warns before someone fills in a report that can't be sent
@router.get("/report-delivery/status")
def delivery_status(db: Session = Depends(get_db), user: User = Depends(require_staff)):
    return {"configured": drive_config(db)[2] is not None, "folder_url": get_setting(db, FOLDER_KEY)}
