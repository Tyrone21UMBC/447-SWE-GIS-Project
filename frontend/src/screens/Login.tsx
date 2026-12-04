import * as React from "react";
import { useState } from "react";
import { NavLink, useLocation, useNavigate, type Location } from "react-router";
import { Mail, Lock, Eye, EyeOff, AlertCircle, CheckCircle2, Info, Loader2 } from "lucide-react";
import AuthLayout from "./AuthLayout.tsx";
import { apiFetch, setSession, toRole } from "../auth.ts";

// What other pages pass when they send someone here
type LoginState = {
  from?: Location;                       // RequireAuth: the page that needed a login
  registered?: boolean; email?: string;  // Register: the account just created
} | null;

const PAGE_NAMES: Record<string, string> = { "/reports": "the inspection checklist", "/admin": "the Admin dashboard" };

export default function Login() {
  const state = useLocation().state as LoginState;
  const from = state?.from;
  const [email, setEmail] = useState(state?.email ?? "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();
  const fromName = from && Object.entries(PAGE_NAMES).find(([path]) => from.pathname.startsWith(path))?.[1];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch("/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        // FastAPI sends a string for HTTPException (including 429 for too many attempts),
        // but a list of objects for 422 validation errors (an overlong email or password)
        setError(typeof err.detail === "string" ? err.detail : "Invalid email or password");
        return;
      }
      const data = await res.json();
      setSession({ token: data.access_token, username: data.username, role: toRole(data.role) });
      // Back to the page that needed a login, or the map
      navigate(from ? from.pathname + from.search : "/", { replace: true });
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={handleSubmit} noValidate>
        <h1>Welcome back</h1>
        <p className="auth-subtitle">Log in with your UMBC email to continue.</p>

        {state?.registered && !error && (
          <div className="auth-alert success" role="status">
            <CheckCircle2 size={18} /> <span>Your account is ready. Log in to get started.</span>
          </div>
        )}
        {fromName && !state?.registered && !error && (
          <div className="auth-alert info" role="status">
            <Info size={18} /> <span>Log in to open {fromName}.</span>
          </div>
        )}
        {error && (
          <div className="auth-alert error" role="alert">
            <AlertCircle size={18} /> <span>{error}</span>
          </div>
        )}

        <div className="auth-field">
          <label className="auth-label" htmlFor="login-email">UMBC email</label>
          <div className="auth-input-wrap">
            <Mail size={18} aria-hidden="true" />
            <input
              id="login-email"
              className="auth-input"
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              autoFocus={!state?.email}
              placeholder="you@umbc.edu"
              value={email}
              onChange={e => setEmail(e.target.value)}
            />
          </div>
        </div>

        <div className="auth-field">
          <label className="auth-label" htmlFor="login-password">Password</label>
          <div className="auth-input-wrap">
            <Lock size={18} aria-hidden="true" />
            <input
              id="login-password"
              className="auth-input has-toggle"
              type={showPassword ? "text" : "password"}
              name="password"
              autoComplete="current-password"
              autoFocus={!!state?.email}
              value={password}
              onChange={e => setPassword(e.target.value)}
            />
            <button
              type="button"
              className="auth-toggle"
              onClick={() => setShowPassword(s => !s)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </div>

        <button type="submit" className="auth-submit" disabled={submitting}>
          {submitting ? <><Loader2 size={18} className="auth-spin" /> Logging in…</> : "Log in"}
        </button>

        <p className="auth-switch">
          New here? <NavLink to="/register">Create an account</NavLink>
        </p>
      </form>
    </AuthLayout>
  );
}
