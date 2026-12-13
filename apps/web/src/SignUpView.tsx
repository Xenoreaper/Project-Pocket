/**
 * The sign-up screen for local accounts: username, password, repeated password.
 *
 * LoginView shows it only when the server announces `registrationEnabled`.
 * The checks below mirror the backend's rules (RegisterRequest in
 * backend/app/api/auth.py) so most mistakes are caught before a request is
 * sent; the server stays the authority and its errors (409 name taken, 403
 * closed, 422) are shown too. After a successful registration we log in with
 * the same credentials: simpler for the user than "now log in" and it reuses
 * the existing login call.
 */
import { useRef, useState, type FormEvent } from "react";
import { loginWithPassword, registerAccount } from "./pocketApi";
import type { PocketSession } from "./session";

/** Backend rule for names: letters, digits, dot, underscore, hyphen (length is checked apart). */
const USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;

/** The error text per field; a missing key means "this field is fine". */
export interface SignUpErrors {
  username?: string;
  password?: string;
  repeat?: string;
}

/**
 * Check the form values with the backend's rules (name 3-64 characters,
 * password 8-256 characters, both passwords equal).
 *
 * @returns the problems found; an empty object means the input is valid
 */
export function validateSignUp(username: string, password: string, repeat: string): SignUpErrors {
  const errors: SignUpErrors = {};
  if (username.length < 3 || username.length > 64) {
    errors.username = "The username must be 3 to 64 characters long.";
  } else if (!USERNAME_PATTERN.test(username)) {
    errors.username = "Use only letters, digits, dots, underscores and hyphens.";
  }
  if (password.length < 8 || password.length > 256) {
    errors.password = "The password must be 8 to 256 characters long.";
  }
  if (repeat !== password) {
    errors.repeat = "The passwords do not match.";
  }
  return errors;
}

interface SignUpViewProps {
  /** Called after the account was created and the automatic login worked. */
  onLoggedIn: (session: PocketSession) => void;
  /** Back to the login form. */
  onCancel: () => void;
}

/** The sign-up form with per-field errors and a server error line. */
export default function SignUpView({ onLoggedIn, onCancel }: SignUpViewProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [errors, setErrors] = useState<SignUpErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Refs let us move the focus to the first invalid field (a11y: keyboard and
  // screen-reader users land where the problem is).
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const repeatRef = useRef<HTMLInputElement>(null);

  /** Validate, register, then log in with the same credentials. */
  async function submit(event: FormEvent) {
    // Without this the browser would reload the page with the form data.
    event.preventDefault();
    setServerError(null);
    const found = validateSignUp(username, password, repeat);
    setErrors(found);
    if (found.username) return void usernameRef.current?.focus();
    if (found.password) return void passwordRef.current?.focus();
    if (found.repeat) return void repeatRef.current?.focus();

    setBusy(true);
    try {
      await registerAccount({ username, password });
    } catch (caught) {
      // 409 "This username is taken.", 403 "Registration is closed ...", ...
      setServerError(caught instanceof Error ? caught.message : "Sign-up failed.");
      setBusy(false);
      return;
    }
    try {
      const response = await loginWithPassword({ username, password });
      onLoggedIn({
        kind: "pocket",
        token: response.token,
        expiresAt: response.expiresAt,
        displayName: response.user.displayName,
      });
    } catch {
      // The account exists now: retrying the sign-up would only give 409, so
      // send the user to the login form instead.
      onCancel();
    }
  }

  return (
    <section className="card login" aria-labelledby="signup-title">
      <h2 id="signup-title">Create account</h2>
      {/* noValidate: our own checks give the messages, not the browser's bubbles. */}
      <form noValidate onSubmit={(event) => void submit(event)}>
        <label>
          Username
          <input
            ref={usernameRef}
            type="text"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            aria-invalid={errors.username ? true : undefined}
            aria-describedby={errors.username ? "signup-username-error" : undefined}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        {errors.username && (
          <p id="signup-username-error" className="error" role="alert">
            {errors.username}
          </p>
        )}
        <label>
          Password
          <input
            ref={passwordRef}
            type="password"
            name="password"
            autoComplete="new-password"
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? "signup-password-error" : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {errors.password && (
          <p id="signup-password-error" className="error" role="alert">
            {errors.password}
          </p>
        )}
        <label>
          Repeat password
          <input
            ref={repeatRef}
            type="password"
            name="repeat"
            autoComplete="new-password"
            aria-invalid={errors.repeat ? true : undefined}
            aria-describedby={errors.repeat ? "signup-repeat-error" : undefined}
            value={repeat}
            onChange={(event) => setRepeat(event.target.value)}
          />
        </label>
        {errors.repeat && (
          <p id="signup-repeat-error" className="error" role="alert">
            {errors.repeat}
          </p>
        )}
        {serverError && (
          <p className="error" role="alert">
            {serverError}
          </p>
        )}
        <button type="submit" className="btn-primary" disabled={busy}>
          Create account
        </button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>
          Back to log in
        </button>
      </form>
    </section>
  );
}
