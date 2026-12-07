"""FUNCTION: request/response schemas, plus app-wide HTTP behaviour (health, headers, CORS)."""
import pytest
from pydantic import ValidationError

from roles import UserRoles
from schema import RoleUpdate, UserCreate, UserLogin, UserResponse


class TestSchemas:
    @pytest.mark.parametrize("value,expected", [
        ("staff", UserRoles.STAFF), ("STAFF", UserRoles.STAFF), ("Staff", UserRoles.STAFF),
        ("admin", UserRoles.ADMIN), ("Visitor", UserRoles.VISITOR),
    ])
    def test_role_update_accepts_any_casing(self, value, expected):
        assert RoleUpdate(role=value).role is expected

    def test_role_update_rejects_unknown(self):
        with pytest.raises(ValidationError):
            RoleUpdate(role="root")

    def test_user_create_normalises(self):
        user = UserCreate(username="  Jo  ", email="Jo@UMBC.EDU", password="password123")
        assert (user.username, user.email) == ("Jo", "jo@umbc.edu")

    def test_user_create_rejects_lookalike_domain(self):
        with pytest.raises(ValidationError):
            UserCreate(username="Jo", email="jo@umbc.edu.evil.com", password="password123")

    def test_user_login_normalises_but_does_not_enforce_signup_rules(self):
        login = UserLogin(email="  Old@Gmail.com ", password="short")
        assert login.email == "old@gmail.com"

    def test_user_response_accepts_older_non_umbc_accounts(self):
        assert UserResponse(id=1, username="x", email="old@gmail.com", role=UserRoles.STAFF).email == "old@gmail.com"


class TestHealthAndHeaders:
    def test_health_check(self, client):
        res = client.get("/")
        assert (res.status_code, res.json()) == (200, {"status": "Healthy"})

    @pytest.mark.parametrize("method,path", [("GET", "/"), ("GET", "/users/me"), ("GET", "/nope"), ("POST", "/login")])
    def test_security_headers_on_every_response_even_errors(self, client, method, path):
        res = client.request(method, path)
        assert res.headers["X-Content-Type-Options"] == "nosniff"
        assert res.headers["X-Frame-Options"] == "DENY"
        assert res.headers["Referrer-Policy"] == "no-referrer"
        assert res.headers["Cache-Control"] == "no-store"

    def test_login_response_is_not_cacheable(self, client, make_user):
        make_user()
        res = client.post("/login", json={"email": "user@umbc.edu", "password": "password123"})
        assert res.headers["Cache-Control"] == "no-store"


class TestCors:
    def preflight(self, client, origin):
        return client.options("/login", headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        })

    @pytest.mark.parametrize("origin", ["http://localhost:5173", "http://localhost:5174"])
    def test_vite_dev_origins_are_allowed(self, client, origin):
        res = self.preflight(client, origin)
        assert res.status_code == 200
        assert res.headers["access-control-allow-origin"] == origin

    @pytest.mark.parametrize("origin", ["https://evil.example", "http://localhost:3000"])
    def test_other_origins_are_refused(self, client, origin):
        assert "access-control-allow-origin" not in self.preflight(client, origin).headers

    def test_cookies_are_not_allowed_cross_origin(self, client):
        assert "access-control-allow-credentials" not in self.preflight(client, "http://localhost:5173").headers

    def test_127_0_0_1_origin_is_not_allowed(self, client):
        """Documents a gotcha: opening Vite at http://127.0.0.1:5173 fails CORS because only
        'localhost' is listed. Change this test if you add the 127.0.0.1 origins."""
        assert "access-control-allow-origin" not in self.preflight(client, "http://127.0.0.1:5173").headers
