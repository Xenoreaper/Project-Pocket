/**
 * Keycloak login for the extension (OpenID Connect with PKCE).
 *
 * How a login works:
 * 1. We read Keycloak's endpoints from its discovery document.
 * 2. We open Keycloak's login page in a separate browser window with
 *    `browser.identity.launchWebAuthFlow`. The user types the password there,
 *    never into the extension.
 * 3. Keycloak redirects to the extension's special redirect address with a
 *    one-time `code`. The browser catches that redirect and hands us the URL.
 * 4. We exchange the code for tokens at Keycloak's token endpoint.
 *
 * PKCE ("proof key for code exchange") replaces a client secret, which an
 * extension could not keep secret: we send a hash of a random value in step 2
 * and the value itself in step 4, so a stolen code alone is useless.
 *
 * Every browser and network call is passed in as a dependency, so the tests
 * run without a real Keycloak.
 */
import type { OidcConfig } from "@project-pocket/shared/api";

/** Tokens from Keycloak, with absolute expiry times (milliseconds since 1970). */
export interface KeycloakTokens {
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  /** `null` when Keycloak gives the refresh token no own expiry. */
  refreshExpiresAt: number | null;
}

/** The Keycloak endpoints the extension needs. */
export interface KeycloakEndpoints {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  /** Ends the Keycloak session on logout; `null` if Keycloak does not offer it. */
  endSessionEndpoint: string | null;
  /** Revokes a single token on logout (RFC 7009); `null` if not offered. */
  revocationEndpoint: string | null;
}

/** Everything the login needs from the outside world. */
export interface KeycloakDeps {
  fetch: typeof fetch;
  /** `browser.identity.launchWebAuthFlow`: opens the login window, returns the redirect URL. */
  launchWebAuthFlow: (details: {
    url: string;
    interactive: boolean;
  }) => Promise<string | undefined>;
  /** `browser.identity.getRedirectURL()`: the address Keycloak sends the user back to. */
  redirectUri: string;
  /** Current time in milliseconds; tests pass a fixed clock. */
  now: () => number;
}

/**
 * A Keycloak step failed. `message` is meant for the user.
 *
 * `unreachable` separates "Keycloak could not be asked" (try again later) from
 * "Keycloak said no" (log in again).
 */
export class KeycloakError extends Error {
  readonly unreachable: boolean;

  constructor(message: string, options?: ErrorOptions & { unreachable?: boolean }) {
    super(message, options);
    this.name = "KeycloakError";
    this.unreachable = options?.unreachable ?? false;
  }
}

/** Is this a plain object whose properties can be read safely? */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Encode bytes as base64url: base64 with `-` and `_`, without `=` padding.
 * OAuth uses this variant because it is safe inside URLs.
 */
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

/**
 * Create a PKCE pair.
 *
 * @returns `verifier` (kept secret until the code exchange) and `challenge`
 *   (its SHA-256 hash, sent with the login request)
 */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken();
  // Web Crypto hashes asynchronously and returns an ArrayBuffer.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

/**
 * Read Keycloak's endpoints from its discovery document.
 *
 * @throws KeycloakError if Keycloak cannot be reached or the document belongs
 *   to another issuer (a man-in-the-middle could otherwise redirect the login)
 */
export async function discoverEndpoints(
  issuer: string,
  fetchFn: typeof fetch,
): Promise<KeycloakEndpoints> {
  let body: unknown;
  try {
    const response = await fetchFn(`${issuer}/.well-known/openid-configuration`);
    if (!response.ok) {
      throw new KeycloakError(`Keycloak answered with HTTP ${response.status}.`);
    }
    body = await response.json();
  } catch (error) {
    if (error instanceof KeycloakError) throw error;
    throw new KeycloakError("Keycloak could not be reached.", { cause: error, unreachable: true });
  }

  if (
    !isRecord(body) ||
    body.issuer !== issuer ||
    typeof body.authorization_endpoint !== "string" ||
    typeof body.token_endpoint !== "string"
  ) {
    throw new KeycloakError("Keycloak's configuration does not match the server's settings.");
  }
  return {
    authorizationEndpoint: body.authorization_endpoint,
    tokenEndpoint: body.token_endpoint,
    endSessionEndpoint:
      typeof body.end_session_endpoint === "string" ? body.end_session_endpoint : null,
    revocationEndpoint:
      typeof body.revocation_endpoint === "string" ? body.revocation_endpoint : null,
  };
}

/** Build the URL of Keycloak's login page (step 2). */
export function buildAuthorizationUrl(
  authorizationEndpoint: string,
  params: { clientId: string; redirectUri: string; state: string; challenge: string },
): string {
  const url = new URL(authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    // "openid" makes it an OpenID Connect login. "offline_access" asks for an
    // offline refresh token: a normal one dies with Keycloak's session after
    // 30 idle minutes, which would log the extension out between two syncs.
    // An offline token lasts until the user logs out (it is revoked then).
    scope: "openid offline_access",
    state: params.state,
    code_challenge: params.challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

/**
 * Take the one-time code from the URL Keycloak redirected to (step 3).
 *
 * @param redirectedTo the URL returned by `launchWebAuthFlow`
 * @param expectedState the `state` we sent; a different one means the
 *   redirect does not belong to our login and must be ignored
 * @throws KeycloakError for errors, a wrong state or a missing code
 */
export function readAuthorizationCode(redirectedTo: string, expectedState: string): string {
  const params = new URL(redirectedTo).searchParams;
  const error = params.get("error");
  if (error) {
    throw new KeycloakError(
      `Keycloak refused the login: ${params.get("error_description") ?? error}.`,
    );
  }
  if (params.get("state") !== expectedState) {
    throw new KeycloakError("The login answer does not belong to this login attempt.");
  }
  const code = params.get("code");
  if (!code) {
    throw new KeycloakError("Keycloak sent no login code.");
  }
  return code;
}

/**
 * Explain a refused token request.
 *
 * "Invalid origin" (HTTP 403) means Keycloak does not accept requests from this
 * extension's address. That is a Keycloak setting, not a wrong login, so the
 * message names the address the admin must add under "Web origins".
 */
async function tokenErrorMessage(response: Response): Promise<string> {
  let error: unknown;
  try {
    const body: unknown = await response.json();
    error = isRecord(body) ? body.error : undefined;
  } catch {
    error = undefined;
  }
  if (response.status === 403 && error === "Invalid origin") {
    return `Keycloak does not accept requests from this extension. Add ${extensionOrigin()} to "Web origins" of the Keycloak client.`;
  }
  return "Keycloak did not issue a token. Please log in again.";
}

/** The extension's own origin, e.g. `chrome-extension://<id>` or `moz-extension://<uuid>`. */
export function extensionOrigin(): string {
  return globalThis.location?.origin ?? "this extension's origin";
}

/**
 * POST a form to Keycloak's token endpoint and read the tokens.
 *
 * Used for the code exchange (step 4) and for renewing tokens later.
 */
async function requestTokens(
  tokenEndpoint: string,
  form: Record<string, string>,
  deps: Pick<KeycloakDeps, "fetch" | "now">,
): Promise<KeycloakTokens> {
  let response: Response;
  try {
    response = await deps.fetch(tokenEndpoint, {
      method: "POST",
      // OAuth token endpoints take form fields, not JSON.
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  } catch (error) {
    throw new KeycloakError("Keycloak could not be reached.", { cause: error, unreachable: true });
  }
  if (!response.ok) {
    throw new KeycloakError(await tokenErrorMessage(response));
  }

  const body: unknown = await response.json();
  if (
    !isRecord(body) ||
    typeof body.access_token !== "string" ||
    typeof body.expires_in !== "number" ||
    typeof body.refresh_token !== "string"
  ) {
    throw new KeycloakError("Keycloak sent an unexpected answer.");
  }

  const issuedAt = deps.now();
  // Keycloak reports lifetimes in seconds. A refresh lifetime of 0 means
  // "no own expiry" (offline tokens), so it is stored as null.
  const refreshSeconds = typeof body.refresh_expires_in === "number" ? body.refresh_expires_in : 0;
  return {
    accessToken: body.access_token,
    accessExpiresAt: issuedAt + body.expires_in * 1000,
    refreshToken: body.refresh_token,
    refreshExpiresAt: refreshSeconds > 0 ? issuedAt + refreshSeconds * 1000 : null,
  };
}

/**
 * Run the complete Keycloak login (steps 1 to 4).
 *
 * @param oidc issuer and client ID, as announced by the Pocket server
 * @returns the tokens and the endpoints needed to renew them later
 * @throws KeycloakError if the user cancels or any step fails
 */
export async function loginWithKeycloak(
  oidc: OidcConfig,
  deps: KeycloakDeps,
): Promise<{ tokens: KeycloakTokens; endpoints: KeycloakEndpoints }> {
  const endpoints = await discoverEndpoints(oidc.issuer, deps.fetch);
  const { verifier, challenge } = await createPkcePair();
  const state = randomToken(16);

  let redirectedTo: string | undefined;
  try {
    redirectedTo = await deps.launchWebAuthFlow({
      url: buildAuthorizationUrl(endpoints.authorizationEndpoint, {
        clientId: oidc.clientId,
        redirectUri: deps.redirectUri,
        state,
        challenge,
      }),
      interactive: true,
    });
  } catch (error) {
    // The browser rejects when the user closes the window, and also when
    // Keycloak refuses the redirect address.
    throw new KeycloakError(
      "The Keycloak login was cancelled or Keycloak does not allow this extension's redirect address.",
      { cause: error },
    );
  }
  if (!redirectedTo) {
    throw new KeycloakError("The Keycloak login was cancelled.");
  }

  const code = readAuthorizationCode(redirectedTo, state);
  const tokens = await requestTokens(
    endpoints.tokenEndpoint,
    {
      grant_type: "authorization_code",
      client_id: oidc.clientId,
      code,
      redirect_uri: deps.redirectUri,
      code_verifier: verifier,
    },
    deps,
  );
  return { tokens, endpoints };
}

/**
 * Get fresh tokens with a refresh token, without showing a login window.
 *
 * @throws KeycloakError if the refresh token is no longer accepted
 */
export function refreshKeycloakTokens(
  tokenEndpoint: string,
  clientId: string,
  refreshToken: string,
  deps: Pick<KeycloakDeps, "fetch" | "now">,
): Promise<KeycloakTokens> {
  return requestTokens(
    tokenEndpoint,
    { grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken },
    deps,
  );
}

/**
 * Invalidate the extension's refresh token at Keycloak on logout.
 *
 * Revocation is preferred: it reliably ends an offline token. Connections
 * stored before revocation was supported only know the end-session endpoint.
 * Best effort: a failure is ignored, because the local logout must work even
 * when Keycloak is down.
 *
 * @param endpoints where to send the request; nothing happens if both are null
 */
export async function endKeycloakSession(
  endpoints: { revocationEndpoint?: string | null; endSessionEndpoint: string | null },
  clientId: string,
  refreshToken: string,
  fetchFn: typeof fetch,
): Promise<void> {
  // `Record<string, string>` is the shape URLSearchParams accepts.
  const form: Record<string, string> = endpoints.revocationEndpoint
    ? { client_id: clientId, token: refreshToken, token_type_hint: "refresh_token" }
    : { client_id: clientId, refresh_token: refreshToken };
  const url = endpoints.revocationEndpoint ?? endpoints.endSessionEndpoint;
  if (!url) {
    return;
  }
  try {
    await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    // Ignored on purpose, see above.
  }
}
