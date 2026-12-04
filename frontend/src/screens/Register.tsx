import * as React from "react";
import { useState } from "react";
import { NavLink, useNavigate } from "react-router";
import { User, Mail, Lock, Eye, EyeOff, AlertCircle, CheckCircle2, Circle, Loader2 } from "lucide-react";
import AuthLayout from "./AuthLayout.tsx";
import { apiFetch } from "../auth.ts";

// Same rules as the backend (schema.py UserCreate)
const MIN_PASSWORD = 8, MAX_PASSWORD = 128, MAX_NAME = 50;

type Field = "username" | "email" | "password";
type Errors = Partial<Record<Field, React.ReactNode>>;

function validate(username: string, email: string, password: string): Errors {
  const errors: Errors = {};
  if (!username.trim()) errors.username = "Enter your name.";
  else if (username.trim().length > MAX_NAME) errors.username = `Use at most ${MAX_NAME} characters.`;
  if (!email.trim()) errors.email = "Enter your UMBC email.";
  else if (!/^[^\s@]+@umbc\.edu$/i.test(email.trim())) errors.email = "Use your @umbc.edu email address.";
  if (password.length < MIN_PASSWORD) errors.password = `Use at least ${MIN_PASSWORD} characters.`;
  else if (password.length > MAX_PASSWORD) errors.password = `Use at most ${MAX_PASSWORD} characters.`;
  return errors;
}

export default function Register() {
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  // A field shows its problem once the person has left it, or tried to submit
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [serverErrors, setServerErrors] = useState<Errors>({});
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();

  const errors = { ...validate(username, email, password), ...serverErrors };
  const shown = (field: Field) => (touched[field] || serverErrors[field] ? errors[field] : undefined);
  const touch = (field: Field) => setTouched(t => ({ ...t, [field]: true }));
  const edit = (field: Field, setter: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setter(e.target.value);
    // Remove the key rather than set it to undefined, which would hide the field's own check
    setServerErrors(({ [field]: _, ...rest }) => rest);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setTouched({ username: true, email: true, password: true });
    if (Object.values(validate(username, email, password)).some(Boolean)) return;

    setSubmitting(true);
    try {
      const res = await apiFetch("/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), email: email.trim(), password }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 409) {
          setServerErrors({ email: <>An account with this email already exists. <NavLink to="/login" state={{ email: email.trim() }} className="auth-inline-link">Log in instead</NavLink></> });
        } else if (res.status === 422 && Array.isArray(err.detail)) {
          // Validation errors name their field in `loc`
          const field = err.detail[0]?.loc?.at(-1) as Field | undefined;
          const message = String(err.detail[0]?.msg ?? "").replace(/^Value error, /, "");
          if (field && ["username", "email", "password"].includes(field)) setServerErrors({ [field]: message || "Check this field." });
          else setFormError("Please check the form and try again.");
        } else {
          // Includes 429 when too many accounts were created from this network
          setFormError(typeof err.detail === "string" ? err.detail : "Could not create the account. Try again.");
        }
        return;
      }
      // Log in with the new account; the email is filled in there
      navigate("/login", { state: { registered: true, email: email.trim() } });
    } catch {
      setFormError("Could not reach the server. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const fieldError = (field: Field) => shown(field) && (
    <span className="auth-error" id={`${field}-error`}><AlertCircle size={14} /> <span>{shown(field)}</span></span>
  );
  const longEnough = password.length >= MIN_PASSWORD;

  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={handleSubmit} noValidate>
        <h1>Create your account</h1>
        <p className="auth-subtitle">For UMBC faculty, staff and students.</p>

        {formError && (
          <div className="auth-alert error" role="alert">
            <AlertCircle size={18} /> <span>{formError}</span>
          </div>
        )}

        <div className="auth-field">
          <label className="auth-label" htmlFor="register-name">Name</label>
          <div className="auth-input-wrap">
            <User size={18} aria-hidden="true" />
            <input id="register-name" className="auth-input" name="name" autoComplete="name" autoFocus
              maxLength={MAX_NAME + 10} value={username} onChange={edit("username", setUsername)} onBlur={() => touch("username")}
              aria-invalid={!!shown("username")} aria-describedby={shown("username") ? "username-error" : undefined} />
          </div>
          {fieldError("username")}
        </div>

        <div className="auth-field">
          <label className="auth-label" htmlFor="register-email">UMBC email</label>
          <div className="auth-input-wrap">
            <Mail size={18} aria-hidden="true" />
            <input id="register-email" className="auth-input" type="email" name="email" autoComplete="email" inputMode="email"
              placeholder="you@umbc.edu" value={email} onChange={edit("email", setEmail)} onBlur={() => touch("email")}
              aria-invalid={!!shown("email")} aria-describedby={shown("email") ? "email-error" : undefined} />
          </div>
          {fieldError("email")}
        </div>

        <div className="auth-field">
          <label className="auth-label" htmlFor="register-password">Password</label>
          <div className="auth-input-wrap">
            <Lock size={18} aria-hidden="true" />
            <input id="register-password" className="auth-input has-toggle" type={showPassword ? "text" : "password"}
              name="password" autoComplete="new-password" value={password} onChange={edit("password", setPassword)}
              onBlur={() => touch("password")} aria-invalid={!!shown("password")}
              aria-describedby={shown("password") ? "password-error" : "password-rule"} />
            <button type="button" className="auth-toggle" onClick={() => setShowPassword(s => !s)}
              aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}>
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
          {shown("password") ? fieldError("password") : (
            <span className={`auth-hint${longEnough ? " met" : ""}`} id="password-rule">
              {longEnough ? <CheckCircle2 size={14} /> : <Circle size={14} />} At least {MIN_PASSWORD} characters
            </span>
          )}
        </div>

        <button type="submit" className="auth-submit" disabled={submitting}>
          {submitting ? <><Loader2 size={18} className="auth-spin" /> Creating account…</> : "Create account"}
        </button>

        <p className="auth-note">New accounts start with Visitor access. An admin can change your role.</p>

        <p className="auth-switch">
          Already have an account? <NavLink to="/login">Log in</NavLink>
        </p>
      </form>
    </AuthLayout>
  );
}
