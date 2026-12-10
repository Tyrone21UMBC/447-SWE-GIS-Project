# Test suite: BMP inspection app

Two independent suites, one per side of the app. Each file covers one main function.

```
backend/                      -> copy next to main.py
  pytest.ini
  requirements-test.txt
  tests/
    conftest.py                 fixtures, isolated test DB, fake Google Drive
    test_01_registration.py     sign-up, @umbc.edu rule, duplicates, sign-up rate limit, admin user list
    test_02_login_logout_sessions.py   login, tokens, expiry, logout, brute-force limits
    test_03_roles_and_access_control.py   role changes, /users/me, full role x endpoint access matrix
    test_04_reports_upload.py   POST /reports: validation, Drive hand-off, every failure path
    test_05_work_orders.py      admin queue: ordering, limit clamp, status updates
    test_06_bmps.py             admin-created BMPs: validation, normalisation, duplicates, delete
    test_07_ratelimiter_unit.py sliding window, Retry-After, purge (fake clock)
    test_08_schemas_and_http.py schemas, health check, security headers, CORS

frontend/                     -> copy next to vite.config.ts (merge into your config if you prefer)
  vitest.config.ts
  src/__tests__/
    setup.ts, helpers.tsx
    auth.test.tsx               session storage, apiFetch, 401 handling, logout, refreshSession
    Login.test.tsx              validation, success + redirect, every error path
    Register.test.tsx           inline validation, success, 409 / 422 / 429 / network errors
    Contact.test.tsx            open/closed badge in Eastern time (incl. DST), role-based report card
    Reports.test.tsx            which BMP the checklist page shows (loading / not found / none), unsent drafts
    reportDraft.test.tsx        unsent checklists kept per person and BMP; site address from location
    Admin.test.tsx              user list, search + filters, role changes, submitted-report tiles and modal
```

## Run

Backend (from `backend/`):
```
pip install -r requirements-test.txt
pytest -v
```
Frontend (from `frontend/`):
```
npm i -D vitest jsdom @testing-library/react @testing-library/jest-dom @testing-library/user-event @vitejs/plugin-react
npx vitest run
```

## Things to know

- **Your Aiven database is never touched.** The backend suite wipes all tables before each test, so
  `conftest.py` ignores `DATABASE_URL` from `.env` and uses a temporary SQLite file. To exercise real
  PostgreSQL, create a *separate* database and set `TEST_DATABASE_URL` (the URL must contain "test", or the suite refuses to start).
- SQLite drops time zones while Postgres keeps them, so `conftest.py` makes SQLite return UTC-aware
  datetimes. Without that, session-expiry checks would crash only in tests.
- **These tests were written against your code but not executed**: the sandbox I used had no network
  access, so I could not install FastAPI or Vitest. The backend files do compile. Expect to fix a few small
  things on the first run (most likely import paths or the React plugin in `vitest.config.ts`) and send me any failures.
- `Admin.tsx` did arrive in your second upload (as `Admin_1.tsx`); I was wrong earlier to call it missing.

## Findings from reading the code

1. **Possible 500 on report upload.** `main.py` reads `result["url"]` and `result["id"]` after `ok: true`
   without checking they exist, so an odd Apps Script reply raises `KeyError` instead of a clean 502.
   Covered by an `xfail` test in `test_04`; it will start passing once you validate the reply.
2. **CORS only lists `localhost`.** Opening Vite at `http://127.0.0.1:5173` fails. `test_08` pins this
   behaviour; update it if you add the 127.0.0.1 origins.

## Not covered (files not provided, or not unit-testable)

- `App.tsx` / the ArcGIS map, `BmpCard`, `bmpLayer.ts`: ArcGIS needs a real browser/WebGL. Use Playwright for
  map clicks, search, "Create a report" and the BMP selection outline.
- `RequireAuth`, `Header`, `PdfViewer`, `BmpSummary`, `BmpInventory`, `WorkOrdersModal`, `data/bmps.ts`: not uploaded
  (they are stubbed in the tests above). Send them and I will add suites; `RequireAuth` and `PdfViewer`
  (which should POST to `/reports`) matter most.
- True end-to-end flow (register -> admin promotes -> staff submits report -> work order completes) and the
  Google Apps Script itself.
