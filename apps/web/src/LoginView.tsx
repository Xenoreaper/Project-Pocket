/**
 * The login screen: a username/password form (local and LDAP accounts) and,
 * when the server announces Keycloak, a "Log in with Keycloak" button.
 *
 * It does not store anything itself: on success it calls `onLoggedIn` and the
 * parent (`App`) keeps the session.
 */
import type { AuthConfig } from "@project-pocket/shared/api";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { startKeycloakLogin } from "./oidc";
import SignUpView from "./SignUpView";
import { fetchAuthConfig, loginWithPassword } from "./pocketApi";
import type { PocketSession } from "./session";

interface LoginViewProps {
  /** A message from the parent, e.g. "Your login has expired." */
  notice: string | null;
  /** Called after a successful password login. */
  onLoggedIn: (session: PocketSession) => void;
  /** Goes to a URL; tests replace it because jsdom cannot navigate. */
  navigate?: (url: string) => void;
}

/** Login form plus the optional Keycloak button. */
export default function LoginView({ notice, onLoggedIn, navigate }: LoginViewProps) {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Which form is shown. The sign-up form is a separate component (SignUpView).
  const [mode, setMode] = useState<"login" | "signup">("login");
  const usernameInput = useRef<HTMLInputElement>(null);

  // Ask the server once which login options it offers. If this fails the
  // password form still works; only the Keycloak button stays hidden.
  useEffect(() => {
    const controller = new AbortController();
    fetchAuthConfig()
      .then((value) => {
        if (!controller.signal.aborted) setConfig(value);
      })
      .catch(() => {
        // Intentionally silent: the password form does not depend on it.
      });
    return () => controller.abort();
  }, []);

  /** Submit the password form. */
  async function submit(event: FormEvent) {
    // Without this the browser would reload the page with the form data.
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await loginWithPassword({ username, password });
      onLoggedIn({
        kind: "pocket",
        token: response.token,
        expiresAt: response.expiresAt,
        displayName: response.user.displayName,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Login failed.");
      setBusy(false);
      // Back to the first field so the user can correct it right away.
      usernameInput.current?.focus();
    }
  }

  /** Leave for Keycloak's login page. The page comes back with `?code=...`. */
  async function keycloak() {
    if (!config?.oidc) return;
    setBusy(true);
    setError(null);
    try {
      await startKeycloakLogin(config.oidc, navigate);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Keycloak login failed.");
      setBusy(false);
    }
  }

  // Only offered when the server allows it (not in LDAP mode, not when closed).
  if (mode === "signup" && config?.registrationEnabled) {
    return <SignUpView onLoggedIn={onLoggedIn} onCancel={() => setMode("login")} />;
  }

  return (
    <section className="card login" aria-labelledby="login-title">
      <h2 id="login-title">Log in</h2>
      {notice && (
        <p className="error" role="alert">
          {notice}
        </p>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <label>
          Username
          <input
            type="text"
            ref={usernameInput}
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            required
            // The server does not say which of the two is wrong, so both are marked.
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : undefined}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            required
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error && (
          <p id="login-error" className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn-primary" disabled={busy}>
          Log in
        </button>
      </form>
      {config?.registrationEnabled && (
        <p className="muted">
          No account yet?{" "}
          <button type="button" className="btn-secondary" onClick={() => setMode("signup")}>
            Create account
          </button>
        </p>
      )}
      {config?.oidc && (
        <>
          <p className="muted">or</p>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => void keycloak()}
          >
            Log in with Keycloak
          </button>
        </>
      )}
    </section>
  );
}
