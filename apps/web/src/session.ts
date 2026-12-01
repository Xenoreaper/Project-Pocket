/**
 * The web app's login session: what is stored, and how to get a valid token.
 *
 * Where the session lives: `localStorage`. That keeps the user logged in after
 * a reload or a restart of the browser, which a phone web app needs. The
 * trade-off: any script running on this page (an XSS bug, a compromised
 * dependency) can read localStorage and steal the token. We accept it because
 * (a) the app shows no user-generated HTML (React escapes all text; links are
 * restricted to http/https), (b) the alternative, an HttpOnly cookie, needs
 * backend changes plus CSRF protection, and (c) the extension keeps its token
 * in browser storage the same way. Logging out revokes the token.
 *
 * Two kinds of session exist: a Pocket token (local and LDAP accounts) and
 * Keycloak tokens, which are renewed with the refresh token before they expire.
 */
import { LOCAL_TOKEN_PREFIX } from "@project-pocket/shared/api";
import { OidcError, refreshKeycloakTokens, revokeKeycloakToken, type KeycloakLogin } from "./oidc";
import { AuthExpiredError, logoutOnServer } from "./pocketApi";

/** localStorage key of the session. */
const SESSION_KEY = "pocket.session";

/** Renew a Keycloak access token this long (ms) before it expires. */
export const REFRESH_MARGIN_MS = 30_000;

/** A login with a Pocket token (`pkt_...`) from the password form. */
export interface PocketSession {
  kind: "pocket";
  token: string;
  /** ISO-8601 UTC timestamp from the server. */
  expiresAt: string;
  displayName: string;
}

/** A Keycloak login. */
export interface KeycloakSession extends KeycloakLogin {
  kind: "keycloak";
}

/** The stored session, one of the two kinds. */
export type Session = PocketSession | KeycloakSession;

/** Is this a plain object whose properties can be read safely? */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Check data read back from localStorage (anything could be in there). */
function isSession(value: unknown): value is Session {
  if (!isRecord(value)) return false;
  if (value.kind === "pocket") {
    return (
      typeof value.token === "string" &&
      value.token.startsWith(LOCAL_TOKEN_PREFIX) &&
      typeof value.expiresAt === "string" &&
      typeof value.displayName === "string"
    );
  }
  if (value.kind === "keycloak") {
    const tokens = value.tokens;
    return (
      typeof value.clientId === "string" &&
      typeof value.tokenEndpoint === "string" &&
      (value.revocationEndpoint === null || typeof value.revocationEndpoint === "string") &&
      isRecord(tokens) &&
      typeof tokens.accessToken === "string" &&
      typeof tokens.accessExpiresAt === "number" &&
      typeof tokens.refreshToken === "string"
    );
  }
  return false;
}

/** Load the stored session; null if none (or storage is unavailable or corrupt). */
export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return isSession(value) ? value : null;
  } catch {
    return null;
  }
}

/** Store the session, or remove it with null. Storage errors are ignored (private mode). */
export function saveSession(session: Session | null): void {
  try {
    if (session) {
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // The user stays logged in until the page is closed.
  }
}

/**
 * Return a token the server will accept, renewing it first if needed.
 *
 * @returns the bearer token and the (possibly updated) session; the caller
 *   must store the session when it changed
 * @throws AuthExpiredError if a Pocket token has expired or Keycloak refuses
 *   the refresh token
 * @throws OidcError if Keycloak cannot be reached (the session stays valid)
 */
export async function getValidToken(
  session: Session,
  now: () => number = Date.now,
): Promise<{ token: string; session: Session }> {
  if (session.kind === "pocket") {
    if (Date.parse(session.expiresAt) <= now()) {
      throw new AuthExpiredError();
    }
    return { token: session.token, session };
  }
  if (session.tokens.accessExpiresAt - REFRESH_MARGIN_MS > now()) {
    return { token: session.tokens.accessToken, session };
  }
  try {
    const tokens = await refreshKeycloakTokens(session, session.tokens.refreshToken, now);
    return { token: tokens.accessToken, session: { ...session, tokens } };
  } catch (error) {
    // Keycloak refused the refresh token: the login is over. But if Keycloak
    // was merely unreachable (offline, restarting) the stored login is still
    // good, so that error goes on to the list's error state with a Retry button.
    if (error instanceof OidcError && !error.unreachable) throw new AuthExpiredError();
    throw error;
  }
}

/** End the session on the server side (best effort); the caller clears local storage. */
export async function endSession(session: Session): Promise<void> {
  if (session.kind === "pocket") {
    await logoutOnServer(session.token);
  } else {
    await revokeKeycloakToken(session, session.tokens.refreshToken);
  }
}
