/**
 * Keycloak login for the web app (OpenID Connect, authorization code flow with PKCE).
 *
 * Unlike the extension (which opens a popup window), a web page logs in with a
 * full-page redirect:
 * 1. `startKeycloakLogin` stores a random PKCE verifier and `state` in
 *    sessionStorage and sends the whole page to Keycloak's login page.
 * 2. The user logs in at Keycloak. The password never touches this app.
 * 3. Keycloak redirects back to this app's own address with `?code=...&state=...`.
 * 4. `completeKeycloakLogin` checks `state`, then exchanges the code (plus the
 *    verifier) for tokens at Keycloak's token endpoint.
 *
 * PKCE replaces a client secret, which a browser app cannot keep secret: we send
 * a hash of the verifier in step 1 and the verifier itself in step 4, so a stolen
 * code alone is useless.
 *
 * The helpers (PKCE, discovery, token requests) are a small copy of
 * `apps/extension/lib/keycloak.ts`. Moving the shared part into
 * `packages/shared` is a follow-up (this task was not allowed to touch it).
 */
import type { OidcConfig } from "@project-pocket/shared/api";

/** Tokens from Keycloak, with absolute expiry times (milliseconds since 1970). */
export interface KeycloakTokens {
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
}

/** The Keycloak endpoints the web app needs. */
export interface KeycloakEndpoints {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  /** Revokes the refresh token on logout (RFC 7009); null if Keycloak does not offer it. */
  revocationEndpoint: string | null;
}

/** What we remember between leaving for Keycloak and coming back. */
interface PendingLogin {
  state: string;
  verifier: string;
  clientId: string;
  redirectUri: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
}

/** sessionStorage key of the pending login (cleared when the tab closes). */
const PENDING_KEY = "pocket.pendingLogin";

/**
 * A Keycloak step failed. `message` is meant for the user.
 *
 * `unreachable` separates "Keycloak could not be asked" (try again later, the
 * login may still be fine) from "Keycloak said no" (log in again).
 */
export class OidcError extends Error {
  readonly unreachable: boolean;

  constructor(message: string, options?: ErrorOptions & { unreachable?: boolean }) {
    super(message, options);
    this.name = "OidcError";
    this.unreachable = options?.unreachable ?? false;
  }
}

/** Is this a plain object whose properties can be read safely? */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Encode bytes as base64url (base64 with `-` and `_`, no padding), safe inside URLs. */
export function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A random value, base64url-encoded; used for the PKCE verifier and `state`. */
function randomToken(byteCount = 32): string {
  // `crypto.getRandomValues` is the browser's cryptographically secure source.
  return base64Url(crypto.getRandomValues(new Uint8Array(byteCount)));
}

/** Create a PKCE pair: a secret `verifier` and its SHA-256 hash, the `challenge`. */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken();
  // Web Crypto hashes asynchronously and returns an ArrayBuffer.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

/**
 * Read Keycloak's endpoints from its discovery document.
 *
 * @throws OidcError if Keycloak cannot be reached or the document belongs to
 *   another issuer (otherwise a man-in-the-middle could redirect the login)
 */
export async function discoverEndpoints(issuer: string): Promise<KeycloakEndpoints> {
  let body: unknown;
  try {
    const response = await fetch(`${issuer}/.well-known/openid-configuration`);
    if (!response.ok) {
      throw new OidcError(`Keycloak answered with HTTP ${response.status}.`);
    }
    body = await response.json();
  } catch (error) {
    if (error instanceof OidcError) throw error;
    throw new OidcError("Keycloak could not be reached.", { cause: error, unreachable: true });
  }
  if (
    !isRecord(body) ||
    body.issuer !== issuer ||
    !isHttpUrl(body.authorization_endpoint) ||
    !isHttpUrl(body.token_endpoint) ||
    (body.revocation_endpoint !== undefined && !isHttpUrl(body.revocation_endpoint))
  ) {
    throw new OidcError("Keycloak's configuration does not match the server's settings.");
  }
  return {
    authorizationEndpoint: body.authorization_endpoint,
    tokenEndpoint: body.token_endpoint,
    revocationEndpoint: isHttpUrl(body.revocation_endpoint) ? body.revocation_endpoint : null,
  };
}

/**
 * Is this an http(s) address? The endpoints come from a network answer and
 * later serve as redirect target, so a `javascript:` URL must never pass.
 */
function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * The address Keycloak sends the user back to: this app's origin and path,
 * without query or hash. The realm allows it as `POCKET_PUBLIC_URL/*`
 * (test realm: `http://localhost:3000/*`).
 */
export function currentRedirectUri(): string {
  return window.location.origin + window.location.pathname;
}

/**
 * Leave the app for Keycloak's login page.
 *
 * @param oidc issuer and client ID announced by `GET /api/auth/config`
 * @param navigate how to go to a URL; tests replace it (jsdom cannot navigate)
 * @throws OidcError if Keycloak cannot be reached
 */
export async function startKeycloakLogin(
  oidc: OidcConfig,
  navigate: (url: string) => void = (url) => window.location.assign(url),
): Promise<void> {
  const endpoints = await discoverEndpoints(oidc.issuer);
  const { verifier, challenge } = await createPkcePair();
  const redirectUri = currentRedirectUri();
  const state = randomToken(16);

  const pending: PendingLogin = {
    state,
    verifier,
    clientId: oidc.clientId,
    redirectUri,
    tokenEndpoint: endpoints.tokenEndpoint,
    revocationEndpoint: endpoints.revocationEndpoint,
  };
  // sessionStorage survives the redirect but is private to this tab and is
  // wiped when the tab closes, which suits a one-time secret.
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));

  const url = new URL(endpoints.authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: oidc.clientId,
    redirect_uri: redirectUri,
    // "openid" makes it an OpenID Connect login. "offline_access" asks for an
    // offline refresh token: a normal one dies with Keycloak's session after
    // 30 idle minutes. An offline token lasts until we revoke it on logout.
    scope: "openid offline_access",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  navigate(url.toString());
}

/** Read and validate the stored pending login; null if there is none. */
function readPending(): PendingLogin | null {
  const raw = sessionStorage.getItem(PENDING_KEY);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      isRecord(value) &&
      typeof value.state === "string" &&
      typeof value.verifier === "string" &&
      typeof value.clientId === "string" &&
      typeof value.redirectUri === "string" &&
      typeof value.tokenEndpoint === "string" &&
      (value.revocationEndpoint === null || typeof value.revocationEndpoint === "string")
    ) {
      return value as unknown as PendingLogin;
    }
  } catch {
    // Fall through: corrupt data counts as "no pending login".
  }
  return null;
}

/** Everything a Keycloak session needs later, to renew and revoke tokens. */
export interface KeycloakLogin {
  clientId: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  tokens: KeycloakTokens;
}

/** Does the query string look like Keycloak's answer (`state` plus `code` or `error`)? */
export function isLoginCallback(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.has("state") && (params.has("code") || params.has("error"));
}

/**
 * Finish a Keycloak login after the redirect back to the app.
 *
 * @param search the query string of the current URL (`window.location.search`)
 * @param now clock in milliseconds; tests pass a fixed one
 * @returns the tokens plus the data needed to renew and revoke them
 * @throws OidcError for a refused login, a wrong `state` or a failed code exchange
 */
export async function completeKeycloakLogin(
  search: string,
  now: () => number = Date.now,
): Promise<KeycloakLogin> {
  const pending = readPending();
  // One-time use: a reload of the callback URL must not replay the code.
  sessionStorage.removeItem(PENDING_KEY);
  const params = new URLSearchParams(search);

  // `state` ties the answer to the login we started; a mismatch means a
  // forged or stale redirect (CSRF protection).
  if (!pending || params.get("state") !== pending.state) {
    throw new OidcError("The login answer does not belong to this login attempt.");
  }
  const error = params.get("error");
  if (error) {
    throw new OidcError(`Keycloak refused the login: ${params.get("error_description") ?? error}.`);
  }
  const code = params.get("code");
  if (!code) {
    throw new OidcError("Keycloak sent no login code.");
  }

  const tokens = await requestTokens(
    pending.tokenEndpoint,
    {
      grant_type: "authorization_code",
      client_id: pending.clientId,
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
    },
    now,
  );
  return {
    clientId: pending.clientId,
    tokenEndpoint: pending.tokenEndpoint,
    revocationEndpoint: pending.revocationEndpoint,
    tokens,
  };
}

/** POST a form to Keycloak's token endpoint and read the tokens. */
async function requestTokens(
  tokenEndpoint: string,
  form: Record<string, string>,
  now: () => number,
): Promise<KeycloakTokens> {
  let response: Response;
  try {
    response = await fetch(tokenEndpoint, {
      method: "POST",
      // OAuth token endpoints take form fields, not JSON.
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  } catch (error) {
    throw new OidcError("Keycloak could not be reached.", { cause: error, unreachable: true });
  }
  if (!response.ok) {
    // 403 "Invalid origin" means this app's address is missing from the
    // client's "Web origins" in Keycloak.
    throw new OidcError(
      response.status === 403
        ? `Keycloak does not accept requests from ${window.location.origin}. Add it to "Web origins" of the Keycloak client.`
        : "Keycloak did not issue a token. Please log in again.",
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OidcError("Keycloak sent an unexpected answer.");
  }
  if (
    !isRecord(body) ||
    typeof body.access_token !== "string" ||
    typeof body.expires_in !== "number" ||
    typeof body.refresh_token !== "string"
  ) {
    throw new OidcError("Keycloak sent an unexpected answer.");
  }
  return {
    accessToken: body.access_token,
    // Keycloak reports the lifetime in seconds.
    accessExpiresAt: now() + body.expires_in * 1000,
    refreshToken: body.refresh_token,
  };
}

/**
 * Get fresh tokens with the refresh token, without showing a login page.
 *
 * @throws OidcError if Keycloak no longer accepts the refresh token
 */
export function refreshKeycloakTokens(
  login: Pick<KeycloakLogin, "clientId" | "tokenEndpoint">,
  refreshToken: string,
  now: () => number = Date.now,
): Promise<KeycloakTokens> {
  return requestTokens(
    login.tokenEndpoint,
    { grant_type: "refresh_token", client_id: login.clientId, refresh_token: refreshToken },
    now,
  );
}

/**
 * Revoke the refresh token at Keycloak on logout. Best effort: a failure is
 * ignored, because the local logout must work even when Keycloak is down.
 */
export async function revokeKeycloakToken(
  login: Pick<KeycloakLogin, "clientId" | "revocationEndpoint">,
  refreshToken: string,
): Promise<void> {
  if (!login.revocationEndpoint) return;
  try {
    await fetch(login.revocationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: login.clientId,
        token: refreshToken,
        token_type_hint: "refresh_token",
      }).toString(),
    });
  } catch {
    // Ignored on purpose, see above.
  }
}
