#!/usr/bin/env python3
"""
Full-stack end-to-end test runner for the UMBC Stormwater BMP app.

Place this file in the parent directory containing both the backend and frontend
folders (auto-detected, or pass --backend-dir / --frontend-dir):

    project_root/
    ├── <backend_dir>/    (contains main.py, database.py, .env)
    ├── <frontend_dir>/   (contains package.json, src/main.tsx)
    └── test_fullstack.py

What it tests:
  1. Backend API + Aiven DB integration (health, security headers, CORS, auth,
     RBAC, users, BMPs, work orders).
  2. Frontend + Backend browser E2E via Playwright (Map, Contact, Register,
     Login, RequireAuth guards & redirect-back, Reports, Admin dashboard,
     live role promotion, WorkOrders modal).

Aiven safety guarantee:
  - Never drops, truncates, or clears existing database tables/rows.
  - Every test user, session, BMP, and work order uses a unique UUID suffix and
    is tracked and deleted in foreign-key-safe order in a `finally` block.
  - Sets dummy APPS_SCRIPT_* env vars on the test backend process so Google
    Drive is never contacted.

Prerequisites:
    pip install playwright httpx python-dotenv sqlalchemy
    playwright install chromium

Usage:
    python test_fullstack.py
    python test_fullstack.py --headed
    python test_fullstack.py --backend-dir backend --frontend-dir frontend
"""

from __future__ import annotations

import argparse
import os
import shutil
import signal
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable


# ---------------------------------------------------------------------------
# Directory Discovery
# ---------------------------------------------------------------------------

def discover_dirs(
    root: Path,
    backend_override: str | None,
    frontend_override: str | None,
) -> tuple[Path, Path]:
    backend_dir = Path(backend_override).resolve() if backend_override else None
    frontend_dir = Path(frontend_override).resolve() if frontend_override else None

    if backend_dir is None or frontend_dir is None:
        for child in sorted(root.iterdir()):
            if not child.is_dir() or child.name.startswith("."):
                continue
            if backend_dir is None and (child / "main.py").exists() and (child / "database.py").exists():
                backend_dir = child.resolve()
            if frontend_dir is None and (child / "package.json").exists() and (
                (child / "src" / "main.tsx").exists() or (child / "src" / "App.tsx").exists()
            ):
                frontend_dir = child.resolve()

    if backend_dir is None or not (backend_dir / "main.py").exists():
        raise SystemExit(
            f"Could not find backend folder (with main.py & database.py) under {root}. "
            "Pass --backend-dir <path>."
        )
    if frontend_dir is None or not (frontend_dir / "package.json").exists():
        raise SystemExit(
            f"Could not find frontend folder (with package.json) under {root}. "
            "Pass --frontend-dir <path>."
        )
    return backend_dir, frontend_dir


# ---------------------------------------------------------------------------
# Process Management
# ---------------------------------------------------------------------------

def wait_for_http(url: str, timeout: float = 30.0, label: str = "service") -> None:
    deadline = time.monotonic() + timeout
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as res:
                if res.status < 500:
                    return
        except Exception as exc:
            last_err = exc
        time.sleep(0.4)
    raise RuntimeError(f"Timed out waiting for {label} at {url}: {last_err}")


def start_backend(backend_dir: Path, port: int) -> subprocess.Popen:
    env = os.environ.copy()
    env["APPS_SCRIPT_URL"] = "http://drive.test/script"
    env["APPS_SCRIPT_SECRET"] = "test-secret"
    cmd = [
        sys.executable,
        "-m",
        "uvicorn",
        "main:app",
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
    ]
    return subprocess.Popen(
        cmd,
        cwd=str(backend_dir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )


def start_frontend(frontend_dir: Path, port: int, backend_url: str) -> subprocess.Popen:
    npm = shutil.which("npm") or shutil.which("npm.cmd")
    if not npm:
        raise RuntimeError("npm was not found on PATH.")
    env = os.environ.copy()
    env.setdefault("VITE_API_URL", backend_url)
    cmd = [npm, "run", "dev", "--", "--port", str(port), "--strictPort"]
    return subprocess.Popen(
        cmd,
        cwd=str(frontend_dir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )


def stop_process(proc: subprocess.Popen | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            proc.terminate()
        else:
            proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=8)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Aiven-Safe Data Tracker & Seed Helpers
# ---------------------------------------------------------------------------

def unique_tag() -> str:
    return uuid.uuid4().hex[:10]


def unique_email(label: str) -> str:
    return f"pytest_e2e_{label}_{unique_tag()}@umbc.edu"


def unique_tracking_number() -> str:
    suffix = uuid.uuid4().int % 9000 + 1000
    letter = chr(ord("A") + (uuid.uuid4().int % 26))
    return f"99-ZZ-{suffix}-9{letter}"


class AivenTracker:
    """Tracks ONLY rows created by this test run and deletes them on teardown."""

    def __init__(self, session_factory, models_mod, auth_mod):
        self.SessionLocal = session_factory
        self.User = models_mod.User
        self.LoginSession = models_mod.LoginSession
        self.WorkOrder = models_mod.WorkOrder
        self.Bmp = models_mod.Bmp
        self.Form = models_mod.Form
        self.hash_token = auth_mod.hash_token

        self.user_ids: set[int] = set()
        self.user_emails: set[str] = set()
        self.token_hashes: set[str] = set()
        self.work_order_ids: set[int] = set()
        self.bmp_ids: set[int] = set()
        self.bmp_tracking_numbers: set[str] = set()

    def track_user(self, user_id: int | None = None, email: str | None = None) -> None:
        if user_id is not None:
            self.user_ids.add(user_id)
        if email is not None:
            self.user_emails.add(email.strip().lower())

    def track_token(self, raw_token: str) -> None:
        self.token_hashes.add(self.hash_token(raw_token))

    def track_work_order(self, order_id: int) -> None:
        self.work_order_ids.add(order_id)

    def track_bmp(self, bmp_id: int | None = None, tracking_number: str | None = None) -> None:
        if bmp_id is not None:
            self.bmp_ids.add(bmp_id)
        if tracking_number is not None:
            self.bmp_tracking_numbers.add(tracking_number.strip().upper())

    def cleanup(self) -> None:
        from sqlalchemy import func

        s = self.SessionLocal()
        try:
            if self.user_emails:
                rows = (
                    s.query(self.User.id)
                    .filter(func.lower(self.User.email).in_(self.user_emails))
                    .all()
                )
                self.user_ids.update(r[0] for r in rows)

            # 1. Work orders
            if self.work_order_ids:
                s.query(self.WorkOrder).filter(
                    self.WorkOrder.id.in_(self.work_order_ids)
                ).delete(synchronize_session=False)
            if self.user_ids:
                s.query(self.WorkOrder).filter(
                    self.WorkOrder.submitted_by.in_(self.user_ids)
                ).delete(synchronize_session=False)

            # 2. BMPs
            if self.bmp_ids:
                s.query(self.Bmp).filter(self.Bmp.id.in_(self.bmp_ids)).delete(
                    synchronize_session=False
                )
            if self.bmp_tracking_numbers:
                s.query(self.Bmp).filter(
                    self.Bmp.tracking_number.in_(self.bmp_tracking_numbers)
                ).delete(synchronize_session=False)
            if self.user_ids:
                s.query(self.Bmp).filter(self.Bmp.created_by.in_(self.user_ids)).delete(
                    synchronize_session=False
                )

            # 3. Forms
            if self.user_ids:
                s.query(self.Form).filter(self.Form.user_id.in_(self.user_ids)).delete(
                    synchronize_session=False
                )

            # 4. Login sessions
            if self.token_hashes:
                s.query(self.LoginSession).filter(
                    self.LoginSession.token_hash.in_(self.token_hashes)
                ).delete(synchronize_session=False)
            if self.user_ids:
                s.query(self.LoginSession).filter(
                    self.LoginSession.user_id.in_(self.user_ids)
                ).delete(synchronize_session=False)

            # 5. Users
            if self.user_ids:
                s.query(self.User).filter(self.User.id.in_(self.user_ids)).delete(
                    synchronize_session=False
                )

            s.commit()
        except Exception:
            s.rollback()
            raise
        finally:
            s.close()


# ---------------------------------------------------------------------------
# Lightweight Test Runner
# ---------------------------------------------------------------------------

@dataclass
class TestResult:
    name: str
    passed: bool
    duration: float
    error: str | None = None


@dataclass
class SuiteRunner:
    results: list[TestResult] = field(default_factory=list)

    def run(self, name: str, fn: Callable[[], None]) -> None:
        t0 = time.monotonic()
        try:
            fn()
            dt = time.monotonic() - t0
            self.results.append(TestResult(name, True, dt))
            print(f"  [PASS] {name} ({dt:.2f}s)")
        except Exception:
            dt = time.monotonic() - t0
            err = traceback.format_exc()
            self.results.append(TestResult(name, False, dt, err))
            print(f"  [FAIL] {name} ({dt:.2f}s)")
            for line in err.strip().splitlines()[-4:]:
                print(f"         {line}")

    def summary(self) -> int:
        passed = sum(1 for r in self.results if r.passed)
        failed = len(self.results) - passed
        print("\n" + "=" * 68)
        print(f"Full-Stack Test Summary: {passed} passed, {failed} failed (total {len(self.results)})")
        print("=" * 68)
        if failed:
            print("\nFailure details:")
            for r in self.results:
                if not r.passed:
                    print(f"\n--- {r.name} ---\n{r.error}")
        return 0 if failed == 0 else 1


# ---------------------------------------------------------------------------
# Main Full-Stack Test Execution
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description="Run full-stack backend + frontend E2E tests.")
    parser.add_argument("--backend-dir", default=os.getenv("BACKEND_DIR"))
    parser.add_argument("--frontend-dir", default=os.getenv("FRONTEND_DIR"))
    parser.add_argument("--backend-port", type=int, default=8000)
    parser.add_argument("--frontend-port", type=int, default=5173)
    parser.add_argument("--headed", action="store_true", help="Show Chromium browser window")
    parser.add_argument(
        "--use-running-servers",
        action="store_true",
        help="Connect to already-running backend/frontend instead of spawning them",
    )
    args = parser.parse_args()

    root = Path(__file__).resolve().parent
    backend_dir, frontend_dir = discover_dirs(root, args.backend_dir, args.frontend_dir)
    backend_url = f"http://localhost:{args.backend_port}"
    frontend_url = f"http://localhost:{args.frontend_port}"

    print(f"Backend directory : {backend_dir}")
    print(f"Frontend directory: {frontend_dir}")

    # Load backend modules & Aiven DB connection (for seeding & safe teardown)
    sys.path.insert(0, str(backend_dir))
    from dotenv import load_dotenv

    load_dotenv(backend_dir / ".env")
    if not os.getenv("DATABASE_URL"):
        raise SystemExit(f"DATABASE_URL not found in {backend_dir / '.env'} or environment.")

    import httpx
    from playwright.sync_api import sync_playwright
    from sqlalchemy import func

    import auth as auth_mod
    import database as db_mod
    import models as models_mod
    import roles as roles_mod
    import security as sec_mod
    import statuses as statuses_mod

    tracker = AivenTracker(db_mod.SessionLocal, models_mod, auth_mod)
    runner = SuiteRunner()

    backend_proc: subprocess.Popen | None = None
    frontend_proc: subprocess.Popen | None = None

    def seed_user(role: roles_mod.UserRoles, label: str, password: str = "StrongTestPass!2026"):
        """Insert a tracked user directly into Aiven (preserves signup rate-limit budget)."""
        email = unique_email(label)
        username = f"e2e_{label}_{unique_tag()[:6]}"
        s = db_mod.SessionLocal()
        try:
            user = models_mod.User(
                username=username,
                email=email,
                hashed_password=sec_mod.hash_password(password),
                role=role,
            )
            s.add(user)
            s.commit()
            s.refresh(user)
            tracker.track_user(user_id=user.id, email=email)
            return user.id, username, email, password
        finally:
            s.close()

    def seed_work_order(submitted_by: int, bmp_name: str):
        s = db_mod.SessionLocal()
        try:
            now = datetime.now(timezone.utc)
            order = models_mod.WorkOrder(
                bmp_id="99-ZZ-4321-1",
                bmp_name=bmp_name,
                filename=f"e2e_{unique_tag()[:6]}.pdf",
                drive_url="http://drive.test/e2e-report",
                status=statuses_mod.WorkOrderStatus.PENDING,
                submitted_by=submitted_by,
                created_at=now,
                updated_at=now - timedelta(minutes=2),
            )
            s.add(order)
            s.commit()
            s.refresh(order)
            tracker.track_work_order(order.id)
            return order.id
        finally:
            s.close()

    try:
        if not args.use_running_servers:
            print(f"\nStarting backend on {backend_url} ...")
            backend_proc = start_backend(backend_dir, args.backend_port)
            wait_for_http(f"{backend_url}/", timeout=30.0, label="FastAPI backend")

            print(f"Starting frontend on {frontend_url} ...")
            frontend_proc = start_frontend(frontend_dir, args.frontend_port, backend_url)
            wait_for_http(frontend_url, timeout=45.0, label="Vite frontend")
        else:
            wait_for_http(f"{backend_url}/", timeout=10.0, label="FastAPI backend")
            wait_for_http(frontend_url, timeout=10.0, label="Vite frontend")

        # Seed helper accounts directly in Aiven so we don't burn the 10/hr signup IP limit
        admin_id, admin_name, admin_email, admin_pw = seed_user(roles_mod.UserRoles.ADMIN, "admin")
        staff_id, staff_name, staff_email, staff_pw = seed_user(roles_mod.UserRoles.STAFF, "staff")
        seeded_bmp_name = f"E2E Test Pond {unique_tag()[:6]}"
        seeded_order_id = seed_work_order(staff_id, seeded_bmp_name)

        # ===================================================================
        # PHASE 1: Backend API + Aiven Integration Probes
        # ===================================================================
        print("\nPhase 1: Backend API & Aiven Integration Tests")
        api = httpx.Client(base_url=backend_url, timeout=15.0)
        admin_token_holder: dict[str, str] = {}

        def t_backend_health_and_cors():
            r = api.get("/", headers={"Origin": frontend_url})
            assert r.status_code == 200 and r.json() == {"status": "Healthy"}
            assert r.headers.get("x-content-type-options") == "nosniff"
            assert r.headers.get("x-frame-options") == "DENY"
            assert r.headers.get("cache-control") == "no-store"
            assert r.headers.get("access-control-allow-origin") == frontend_url

        def t_backend_auth_and_rbac():
            r = api.post("/login", json={"email": admin_email, "password": admin_pw})
            assert r.status_code == 200, r.text
            token = r.json()["access_token"]
            tracker.track_token(token)
            admin_token_holder["token"] = token
            headers = {"Authorization": f"Bearer {token}"}

            me = api.get("/users/me", headers=headers)
            assert me.status_code == 200 and me.json()["id"] == admin_id

            # Admin cannot change own role -> 400
            self_patch = api.patch(
                f"/users/{admin_id}/role", headers=headers, json={"role": "visitor"}
            )
            assert self_patch.status_code == 400

            # Unauthenticated /users -> 401
            assert api.get("/users").status_code == 401

        def t_backend_bmps_lifecycle():
            headers = {"Authorization": f"Bearer {admin_token_holder['token']}"}
            tracking = unique_tracking_number()
            tracker.track_bmp(tracking_number=tracking)
            payload = {
                "tracking_number": tracking.lower(),
                "name": "E2E Bioretention",
                "facility_type": "Bioretention",
                "lat": 39.255,
                "lon": -76.711,
            }
            created = api.post("/bmps", headers=headers, json=payload)
            assert created.status_code == 201, created.text
            bmp_id = created.json()["id"]
            tracker.track_bmp(bmp_id=bmp_id, tracking_number=tracking)
            assert created.json()["tracking_number"] == tracking

            listed = api.get("/bmps")
            assert listed.status_code == 200
            assert tracking in [b["tracking_number"] for b in listed.json()]

            dup = api.post("/bmps", headers=headers, json=payload)
            assert dup.status_code == 409

            deleted = api.delete(f"/bmps/{bmp_id}", headers=headers)
            assert deleted.status_code == 204

        def t_backend_work_orders_lifecycle():
            headers = {"Authorization": f"Bearer {admin_token_holder['token']}"}
            listed = api.get("/work-orders", headers=headers)
            assert listed.status_code == 200
            assert any(o["id"] == seeded_order_id for o in listed.json())

            patched = api.patch(
                f"/work-orders/{seeded_order_id}",
                headers=headers,
                json={"status": "in_progress"},
            )
            assert patched.status_code == 200
            assert patched.json()["status"] == "in_progress"

        runner.run("Backend: health, security headers & CORS", t_backend_health_and_cors)
        runner.run("Backend: login, /users/me & RBAC guards", t_backend_auth_and_rbac)
        runner.run("Backend: BMPs create / public list / 409 / delete", t_backend_bmps_lifecycle)
        runner.run("Backend: Work orders list & status PATCH", t_backend_work_orders_lifecycle)
        api.close()

        # ===================================================================
        # PHASE 2: Frontend + Backend Browser E2E Tests (Playwright)
        # ===================================================================
        print("\nPhase 2: Frontend <-> Backend End-to-End Browser Tests")

        registered_email = unique_email("ui_reg")
        registered_username = f"e2e_ui_{unique_tag()[:6]}"
        registered_password = "UiTestPassword!2026"
        tracker.track_user(email=registered_email)

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=not args.headed)

            def ui_login(page, email: str, password: str):
                page.goto(f"{frontend_url}/login", wait_until="networkidle")
                page.locator('input[type="email"]').fill(email)
                page.locator('input[type="password"]').fill(password)
                page.get_by_role("button", name="Submit").click()

            # 1. Public pages: Map (/) and Contact (/contact)
            def t_e2e_public_pages():
                ctx = browser.new_context()
                page = ctx.new_page()
                page_errors: list[str] = []
                page.on("pageerror", lambda e: page_errors.append(str(e)))

                page.goto(f"{frontend_url}/", wait_until="domcontentloaded")
                page.locator("arcgis-map").wait_for(state="attached", timeout=15000)

                page.goto(f"{frontend_url}/contact", wait_until="networkidle")
                assert page.get_by_role("heading", name="Contact Facilities Management").is_visible()
                assert page.get_by_text("410-455-3219").is_visible()
                assert page.get_by_role("banner").get_by_role("link", name="Log in").is_visible()
                assert page.get_by_role("main").get_by_role("link", name="Log in").is_visible()
                assert not page_errors, f"Uncaught JS errors: {page_errors}"
                ctx.close()

            # 2. Register page validation + real signup -> Aiven DB
            def t_e2e_register_flow():
                ctx = browser.new_context()
                page = ctx.new_page()
                page.goto(f"{frontend_url}/register", wait_until="networkidle")

                # Client-side mismatch check
                page.locator("#username").fill(registered_username)
                page.locator("#email").fill(registered_email)
                page.locator("#password").fill(registered_password)
                page.locator("#confirmPassword").fill("DifferentPassword!99")
                page.get_by_role("button", name="Submit").click()
                page.get_by_text("Passwords do not match.").wait_for(timeout=5000)

                # Backend 422 non-UMBC email check
                page.locator("#email").fill("notumbc@gmail.com")
                page.locator("#confirmPassword").fill(registered_password)
                page.get_by_role("button", name="Submit").click()
                page.get_by_text("Please use your @umbc.edu email address.").wait_for(timeout=8000)

                # Valid registration -> redirects to /login
                page.locator("#email").fill(registered_email)
                page.get_by_role("button", name="Submit").click()
                page.wait_for_url("**/login", timeout=10000)

                # Verify user persisted in Aiven as VISITOR with Argon2 hash
                s = db_mod.SessionLocal()
                try:
                    u = s.query(models_mod.User).filter(
                        func.lower(models_mod.User.email) == registered_email
                    ).one()
                    tracker.track_user(user_id=u.id, email=registered_email)
                    assert u.role == roles_mod.UserRoles.VISITOR
                    assert u.hashed_password.startswith("$argon2")
                finally:
                    s.close()

                # Duplicate signup surfaces backend 409 message
                page.goto(f"{frontend_url}/register", wait_until="networkidle")
                page.locator("#username").fill("DupName")
                page.locator("#email").fill(registered_email.upper())
                page.locator("#password").fill(registered_password)
                page.locator("#confirmPassword").fill(registered_password)
                page.get_by_role("button", name="Submit").click()
                page.get_by_text("An account with this email already exists").wait_for(timeout=8000)
                ctx.close()

            # 3. Visitor login, Contact role state, and RequireAuth blocking
            def t_e2e_visitor_login_and_guards():
                ctx = browser.new_context()
                page = ctx.new_page()

                # Wrong password shows backend 401 message
                ui_login(page, registered_email, "WrongPassword!123")
                page.get_by_text("Invalid email or password").wait_for(timeout=8000)

                # Correct login -> redirects to map "/"
                page.locator('input[type="password"]').fill(registered_password)
                page.get_by_role("button", name="Submit").click()
                page.wait_for_url(f"{frontend_url}/", timeout=10000)

                # Contact page reflects logged-in Visitor
                page.goto(f"{frontend_url}/contact", wait_until="networkidle")
                page.get_by_text("Reports need a Staff account").wait_for(timeout=5000)
                assert page.get_by_role("link", name="Open the map").is_visible()

                # Visitor cannot access /admin
                page.goto(f"{frontend_url}/admin", wait_until="networkidle")
                assert page.get_by_role("heading", name="Admin dashboard").count() == 0
                ctx.close()

            # 4. Staff redirect-back on /reports
            def t_e2e_staff_reports_redirect():
                ctx = browser.new_context()
                page = ctx.new_page()

                # Unauthenticated /reports -> redirected to /login
                page.goto(f"{frontend_url}/reports", wait_until="networkidle")
                page.wait_for_url("**/login", timeout=10000)

                # Log in as Staff -> redirected back to /reports
                page.locator('input[type="email"]').fill(staff_email)
                page.locator('input[type="password"]').fill(staff_pw)
                page.get_by_role("button", name="Submit").click()
                page.wait_for_url("**/reports", timeout=10000)
                page.get_by_text("No BMP selected. Pick one on the map to prefill the checklist.").wait_for(
                    timeout=10000
                )

                # Unknown BMP ID message
                page.goto(f"{frontend_url}/reports/99-ZZ-0000-1", wait_until="networkidle")
                page.get_by_text('No BMP with ID "99-ZZ-0000-1".').wait_for(timeout=10000)
                ctx.close()

            # 5. Admin Dashboard: work orders, user search, live role change -> Aiven DB
            def t_e2e_admin_dashboard():
                ctx = browser.new_context()
                page = ctx.new_page()

                ui_login(page, admin_email, admin_pw)
                page.wait_for_url(f"{frontend_url}/", timeout=10000)

                page.goto(f"{frontend_url}/admin", wait_until="networkidle")
                page.get_by_role("heading", name="Admin dashboard").wait_for(timeout=10000)

                # Seeded work order appears in Recent work orders
                page.get_by_text(seeded_bmp_name).wait_for(timeout=10000)

                # Open WorkOrdersModal
                page.get_by_role("button", name="View all work orders").click()
                page.get_by_text(seeded_bmp_name).first.wait_for(timeout=5000)
                page.keyboard.press("Escape")

                # Admin's own role selector is disabled
                search_input = page.get_by_placeholder("Search name or email")
                search_input.fill(admin_email)
                own_select = page.get_by_label(f"Role for {admin_name}")
                own_select.wait_for(timeout=8000)
                assert own_select.is_disabled(), "Admin's own role dropdown should be disabled"

                # Search for our UI-registered visitor and promote them to Staff
                search_input.fill(registered_email)
                target_select = page.get_by_label(f"Role for {registered_username}")
                target_select.wait_for(timeout=8000)

                page.once("dialog", lambda d: d.accept())
                target_select.select_option("staff")

                # Wait for UI confirmation notice
                page.get_by_text(f"{registered_username} is now Staff.").wait_for(timeout=10000)

                # Verify role change persisted in Aiven DB
                s = db_mod.SessionLocal()
                try:
                    u = s.query(models_mod.User).filter(
                        func.lower(models_mod.User.email) == registered_email
                    ).one()
                    assert u.role == roles_mod.UserRoles.STAFF
                finally:
                    s.close()

                ctx.close()

            runner.run("E2E: Public map & Contact page", t_e2e_public_pages)
            runner.run("E2E: Register validation, signup & Aiven persistence", t_e2e_register_flow)
            runner.run("E2E: Visitor login, Contact state & RequireAuth guard", t_e2e_visitor_login_and_guards)
            runner.run("E2E: Staff /reports redirect-back & BMP lookup", t_e2e_staff_reports_redirect)
            runner.run("E2E: Admin dashboard, WorkOrders & live role promotion", t_e2e_admin_dashboard)

            browser.close()

    finally:
        print("\nCleaning up servers and test-created Aiven rows...")
        stop_process(frontend_proc)
        stop_process(backend_proc)
        try:
            tracker.cleanup()
            print("Aiven cleanup complete (pre-existing data untouched).")
        except Exception as exc:
            print(f"WARNING: Aiven cleanup encountered an error: {exc}")

    return runner.summary()


if __name__ == "__main__":
    raise SystemExit(main())
