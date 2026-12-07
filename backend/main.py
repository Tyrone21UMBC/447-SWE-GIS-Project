import base64
import binascii
import json
import logging
import os
import urllib.error
import urllib.request

from fastapi import FastAPI, Depends, HTTPException, Request
from security import DUMMY_HASH, hash_password, require_admin, require_staff, verify_password
from models import User, LoginSession, WorkOrder
from schema import UserCreate, UserResponse, UserLogin, ReportUpload, Token
from database import get_db, engine, Base
from ratelimit import login_failures_by_email, login_failures_by_ip, signups_by_ip
from sqlalchemy import func
from sqlalchemy.exc import OperationalError, IntegrityError, ProgrammingError
from sqlalchemy.orm import Session
from fastapi.middleware.cors import CORSMiddleware
from auth import create_session, hash_token, oauth2_scheme
from routers import bmps, users, work_orders


logger = logging.getLogger("uvicorn.error")

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:5174"],
    allow_credentials=False,   # the token goes in a header; no cookies to send
    allow_methods=["*"],
    allow_headers=["*"],
)

# The API only returns JSON: don't let browsers sniff it as something else, frame it,
# or keep user lists and tokens in their cache
@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cache-Control", "no-store")
    return response

app.include_router(users.router)
app.include_router(work_orders.router)
app.include_router(bmps.router)

Base.metadata.create_all(bind=engine)

# create_all skips tables that already exist, so older databases get the unique email
# index here. It can't be built while two accounts share an email; sign-up still
# refuses new duplicates, and the warning says what to clean up.
for index in User.__table__.indexes:
    try:
        index.create(bind=engine, checkfirst=True)
    except (IntegrityError, ProgrammingError, OperationalError):
        logger.warning("Could not create index %s: some users share an email (ignoring case). "
                       "Merge or delete the duplicates, then restart.", index.name)

def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"

# Google Apps Script web app that saves reports into the shared Drive folder
APPS_SCRIPT_URL = os.getenv("APPS_SCRIPT_URL")
APPS_SCRIPT_SECRET = os.getenv("APPS_SCRIPT_SECRET")


# Health Checkpoint
@app.get("/")
async def read_root():
    return {"status": "Healthy"}

# Create a user
@app.post("/users")
def create_user(user: UserCreate, request: Request, db: Session = Depends(get_db)):
    ip = f"ip:{client_ip(request)}"
    signups_by_ip.check(ip)
    signups_by_ip.hit(ip)

    duplicate = HTTPException(status_code=409, detail="An account with this email already exists")
    if db.query(User).filter(func.lower(User.email) == user.email).first():
        raise duplicate

    new_user = User(
            username=user.username,
            email=user.email,
            hashed_password=hash_password(user.password)
            )

    db.add(new_user)
    try:
        db.commit()
    except IntegrityError:   # the same email signing up twice at once
        db.rollback()
        raise duplicate
    db.refresh(new_user)
    return {
        "message": "User created successfully!",
        "user_id": new_user.id,
        "username": new_user.username
    }

# View users
@app.get("/users", response_model=list[UserResponse])
def get_users(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    return db.query(User).all()

# Log In verification
@app.post("/login", response_model=Token)
def login(user: UserLogin, request: Request, db: Session = Depends(get_db)):
    email_key, ip_key = f"email:{user.email}", f"ip:{client_ip(request)}"
    login_failures_by_email.check(email_key)
    login_failures_by_ip.check(ip_key)

    # Older databases may have the same email twice, in different cases; try each
    candidates = db.query(User).filter(func.lower(User.email) == user.email).order_by(User.id).all()
    db_user = next((u for u in candidates if verify_password(user.password, u.hashed_password)), None)
    if not candidates:
        verify_password(user.password, DUMMY_HASH)

    if not db_user:
        login_failures_by_email.hit(email_key)
        login_failures_by_ip.hit(ip_key)
        raise HTTPException(
            status_code=401,
            detail="Invalid email or password"
        )
    login_failures_by_email.reset(email_key)
    token = create_session(db, db_user.id)
    return {
            "access_token": token,
            "token_type": "bearer",
            "role": db_user.role,
            "username": db_user.username
    }
@app.post("/logout", status_code=204)
def logout(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    db.query(LoginSession).filter(LoginSession.token_hash == hash_token(token)).delete()
    db.commit()

# Save a submitted report PDF to Google Drive
@app.post("/reports")
def upload_report(report: ReportUpload, user: User = Depends(require_staff), db: Session = Depends(get_db)):
    if not APPS_SCRIPT_URL or not APPS_SCRIPT_SECRET:
        raise HTTPException(status_code=500, detail="Report upload is not configured")

    try:
        pdf = base64.b64decode(report.pdf, validate=True)
    except binascii.Error:
        raise HTTPException(status_code=400, detail="Invalid PDF data")
    if not pdf.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="File is not a PDF")

    # The secret stays here on the server; the browser never sees it
    body = json.dumps({"secret": APPS_SCRIPT_SECRET, "filename": report.filename, "pdf": report.pdf})
    request = urllib.request.Request(APPS_SCRIPT_URL, body.encode(), {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=60) as res:
            result = json.loads(res.read())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        raise HTTPException(status_code=502, detail="Could not reach Google Drive")

    if not result.get("ok"):
        raise HTTPException(status_code=502, detail="Google Drive rejected the report")

    # Each report opens a work order for the admins to track
    order = WorkOrder(
        bmp_id=report.bmp_id,
        bmp_name=report.bmp_name,
        filename=report.filename,
        drive_url=result["url"],
        submitted_by=user.id
    )
    db.add(order)
    db.commit()
    return {"message": "Report saved", "drive_file_id": result["id"], "drive_url": result["url"], "work_order_id": order.id}
