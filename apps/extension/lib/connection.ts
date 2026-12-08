/**
 * The extension's connection to a Pocket server.
 *
 * Saving pages never needs a server (local first). This module only manages
 * the optional link to one: the server address, the login and the token that
 * later sync requests send. The connection is one JSON record in
 * `browser.storage.local` under `pocket:v1:connection`.
 *
 * Three login ways, decided by the server (`GET /api/auth/config`):
 * - local accounts and LDAP: username and password, sent to the Pocket server,
 *   which answers with a Pocket token (`pkt_…`);
 * - Keycloak: the login runs on Keycloak's own page (`lib/keycloak.ts`), and
 *   the extension keeps Keycloak's tokens, renewing them before they expire.
 *
 * Network calls get `fetch` and the clock as dependencies, so the tests need
 * no server.
 */
import {
  API_ROUTES,
  apiErrorMessage,
  isApiUser,
  isAuthConfig,
  isLoginResponse,
  type ApiUser,
  type AuthConfig,
  type AuthProvider,
  type Credentials,
  type OidcConfig,
} from "@project-pocket/shared/api";
import { browser } from "wxt/browser";
import { resetSyncStates } from "./storage";
import {
  KeycloakError,
  endKeycloakSession,
  loginWithKeycloak,
  refreshKeycloakTokens,
  type KeycloakDeps,
} from "./keycloak";

/** Storage key of the connection record. */
export const CONNECTION_KEY = "pocket:v1:connection";

/** Renew a Keycloak access token this long before it expires. */
const REFRESH_MARGIN_MS = 30_000;

/** How the extension proves who it is to the server. */
export type ServerAuth =
  | { kind: "pocket"; token: string; expiresAt: string }
  | {
      kind: "keycloak";
      clientId: string;
      tokenEndpoint: string;
      endSessionEndpoint: string | null;
      /** Missing in connections stored before revocation was supported. */
      revocationEndpoint?: string | null;
      accessToken: string;
      /** Milliseconds since 1970, like `Date.now()`. */
      accessExpiresAt: number;
      refreshToken: string;
      refreshExpiresAt: number | null;
    };

/** A stored connection to a Pocket server. */
export interface ServerConnection {
  /** Server address without trailing slash, e.g. `https://pocket.example.org`. */
  serverUrl: string;
  provider: AuthProvider;
  user: ApiUser;
  auth: ServerAuth;
  /** ISO-8601 time of the login. */
  connectedAt: string;
}

/** Network calls and the clock; production uses the real ones. */
export interface ConnectionDeps {
  fetch: typeof fetch;
  now: () => number;
}

/**
 * Why a connection step failed. The `kind` lets the UI react: `auth` means
 * "log in again", `network` means "try again later".
 */
export type ConnectionErrorKind = "address" | "network" | "server" | "auth";

/** A connection step failed. `message` is meant for the user. */
export class ConnectionError extends Error {
  readonly kind: ConnectionErrorKind;

  constructor(kind: ConnectionErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConnectionError";
    this.kind = kind;
  }
}

/**
 * Real dependencies. `fetch` is wrapped because calling the browser's `fetch`
 * detached from `window` throws "Illegal invocation" in some browsers.
 */
export const defaultDeps: ConnectionDeps = {
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
};

/** Is this a plain object whose properties can be read safely? */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Turn what the user typed into a clean server address.
 *
 * A missing scheme becomes `https://`, because a public server should only be
 * reached encrypted; `http://` must be typed on purpose (e.g. for localhost).
 *
 * @returns origin plus path, without trailing slash
 * @throws ConnectionError (`address`) for anything that is not an http(s) URL
 */
export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  // A scheme is letters followed by "://"; without one we assume https.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ConnectionError("address", "This is not a valid server address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConnectionError("address", "The server address must start with https:// or http://.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConnectionError(
      "address",
      "Enter only the server address, without login data or ?/#.",
    );
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/**
 * The host-permission pattern for an address, e.g. `https://pocket.example.org/*`.
 * The browser asks the user for exactly this pattern when connecting.
 */
export function originPattern(address: string): string {
  return `${new URL(address).origin}/*`;
}

/**
 * Ask the browser for access to the given addresses.
 *
 * MUST be the first `await` in a click handler: browsers allow the permission
 * prompt only as a direct reaction to a user action, and an earlier `await`
 * ends that reaction.
 *
 * @returns whether the user granted access
 */
export function requestAccess(addresses: string[]): Promise<boolean> {
  return browser.permissions.request({ origins: addresses.map(originPattern) });
}

/** Whether the user is warned before sending a password to this address. */
export function isUnencrypted(serverUrl: string): boolean {
  const url = new URL(serverUrl);
  return url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/**
 * Send one request and parse the JSON answer.
 *
 * @returns status and body (`undefined` if the body is not JSON)
 * @throws ConnectionError (`network`) if the server cannot be reached
 */
async function requestJson(
  url: string,
  init: RequestInit,
  deps: ConnectionDeps,
): Promise<{ status: number; ok: boolean; body: unknown }> {
  let response: Response;
  try {
    response = await deps.fetch(url, init);
  } catch (error) {
    throw new ConnectionError(
      "network",
      "The server could not be reached. Check the address and your connection.",
      { cause: error },
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return { status: response.status, ok: response.ok, body };
}

/**
 * Ask a server which login it offers.
 *
 * @throws ConnectionError if it is unreachable or not a Pocket server
 */
export async function fetchAuthConfig(
  serverUrl: string,
  deps: ConnectionDeps = defaultDeps,
): Promise<AuthConfig> {
  const { ok, status, body } = await requestJson(`${serverUrl}${API_ROUTES.authConfig}`, {}, deps);
  if (!ok) {
    throw new ConnectionError("server", apiErrorMessage(status, body));
  }
  if (!isAuthConfig(body)) {
    throw new ConnectionError(
      "server",
      "This address answers, but it is not a compatible Pocket server.",
    );
  }
  return body;
}

/** Read the stored connection, or `undefined` if there is none or it is broken. */
export async function getConnection(): Promise<ServerConnection | undefined> {
  const stored = await browser.storage.local.get(CONNECTION_KEY);
  const value = stored[CONNECTION_KEY];
  // A light check is enough: only this module writes the record.
  if (
    isRecord(value) &&
    typeof value.serverUrl === "string" &&
    isApiUser(value.user) &&
    isRecord(value.auth)
  ) {
    return value as unknown as ServerConnection;
  }
  return undefined;
}

/** Store a connection, replacing any previous one. */
async function saveConnection(connection: ServerConnection): Promise<ServerConnection> {
  await browser.storage.local.set({ [CONNECTION_KEY]: connection });
  return connection;
}

/**
 * Log in with username and password (local account or LDAP).
 *
 * @throws ConnectionError: `auth` for a wrong login, `network`/`server` otherwise
 */
export async function loginWithPassword(
  serverUrl: string,
  provider: AuthProvider,
  credentials: Credentials,
  deps: ConnectionDeps = defaultDeps,
): Promise<ServerConnection> {
  const { ok, status, body } = await requestJson(
    `${serverUrl}${API_ROUTES.login}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
    },
    deps,
  );
  if (!ok) {
    throw new ConnectionError(status === 401 ? "auth" : "server", apiErrorMessage(status, body));
  }
  if (!isLoginResponse(body)) {
    throw new ConnectionError("server", "The server sent an unexpected login answer.");
  }
  return saveConnection({
    serverUrl,
    provider,
    user: body.user,
    auth: { kind: "pocket", token: body.token, expiresAt: body.expiresAt },
    connectedAt: new Date(deps.now()).toISOString(),
  });
}

/** Ask the server who a bearer token belongs to. */
async function fetchCurrentUser(
  serverUrl: string,
  token: string,
  deps: ConnectionDeps,
): Promise<ApiUser> {
  const { ok, status, body } = await requestJson(
    `${serverUrl}${API_ROUTES.me}`,
    { headers: { Authorization: `Bearer ${token}` } },
    deps,
  );
  if (!ok) {
    throw new ConnectionError(status === 401 ? "auth" : "server", apiErrorMessage(status, body));
  }
  if (!isApiUser(body)) {
    throw new ConnectionError("server", "The server sent an unexpected user answer.");
  }
  return body;
}

/**
 * Log in through Keycloak and check that the Pocket server accepts the result.
 *
 * @param keycloakDeps browser parts of the login; defaults to the real `browser.identity`
 * @throws ConnectionError (`auth` if the login fails or is cancelled)
 */
export async function loginWithKeycloakAccount(
  serverUrl: string,
  oidc: OidcConfig,
  deps: ConnectionDeps = defaultDeps,
  keycloakDeps: Pick<KeycloakDeps, "launchWebAuthFlow" | "redirectUri"> = {
    launchWebAuthFlow: (details) => browser.identity.launchWebAuthFlow(details),
    redirectUri: browser.identity.getRedirectURL(),
  },
): Promise<ServerConnection> {
  let result: Awaited<ReturnType<typeof loginWithKeycloak>>;
  try {
    result = await loginWithKeycloak(oidc, { ...deps, ...keycloakDeps });
  } catch (error) {
    if (error instanceof KeycloakError) {
      throw new ConnectionError("auth", error.message, { cause: error });
    }
    throw error;
  }
  const { tokens, endpoints } = result;
  // The server must accept the token; this also gives us the user's name.
  const user = await fetchCurrentUser(serverUrl, tokens.accessToken, deps);
  return saveConnection({
    serverUrl,
    provider: "keycloak",
    user,
    auth: {
      kind: "keycloak",
      clientId: oidc.clientId,
      tokenEndpoint: endpoints.tokenEndpoint,
      endSessionEndpoint: endpoints.endSessionEndpoint,
      revocationEndpoint: endpoints.revocationEndpoint,
      ...tokens,
    },
    connectedAt: new Date(deps.now()).toISOString(),
  });
}

/**
 * Return a token for the next request to the server.
 *
 * A Keycloak access token lives only a few minutes, so it is renewed when it
 * expires within 30 seconds. If renewal is refused, the session at Keycloak has
 * ended; the connection is removed so the UI asks for a new login.
 *
 * @returns the connection and the bearer token to send
 * @throws ConnectionError: `auth` when not connected or a new login is needed
 */
export async function getAccessToken(
  deps: ConnectionDeps = defaultDeps,
): Promise<{ connection: ServerConnection; token: string }> {
  const connection = await getConnection();
  if (!connection) {
    throw new ConnectionError("auth", "Not connected to a server.");
  }
  const { auth } = connection;
  if (auth.kind === "pocket") {
    if (Date.parse(auth.expiresAt) <= deps.now()) {
      await clearConnection();
      throw new ConnectionError("auth", "The login has expired. Please log in again.");
    }
    return { connection, token: auth.token };
  }

  if (auth.accessExpiresAt - REFRESH_MARGIN_MS > deps.now()) {
    return { connection, token: auth.accessToken };
  }
  let tokens;
  try {
    tokens = await refreshKeycloakTokens(
      auth.tokenEndpoint,
      auth.clientId,
      auth.refreshToken,
      deps,
    );
  } catch (error) {
    // "Could not be reached" may pass; a refused refresh token will not.
    if (error instanceof KeycloakError && error.unreachable) {
      throw new ConnectionError("network", error.message, { cause: error });
    }
    await clearConnection();
    throw new ConnectionError("auth", "The Keycloak login has expired. Please log in again.", {
      cause: error,
    });
  }
  const renewed = await saveConnection({ ...connection, auth: { ...auth, ...tokens } });
  return { connection: renewed, token: tokens.accessToken };
}

/**
 * Remove the stored connection without telling the server.
 *
 * Also resets every page to "not synced": the next login may be another server
 * or account, which has none of these pages yet.
 */
export async function clearConnection(): Promise<void> {
  await browser.storage.local.remove(CONNECTION_KEY);
  await resetSyncStates();
}

/** How long the server is given to hear about a logout before we give up. */
const LOGOUT_NOTIFY_TIMEOUT_MS = 5_000;

/**
 * Log out: forget the connection locally FIRST, then tell the server.
 *
 * Why this order: the user must be logged out at once, even if the server is
 * unreachable (a request to a dead server can hang for a long time). The
 * tokens are read before clearing, because clearing deletes them; they are
 * only needed for the notification.
 *
 * The notification (Pocket logout or Keycloak revocation) is best effort: it
 * is NOT awaited, it gets an `AbortSignal.timeout` (standard in Chrome and
 * Firefox) so it cannot hang forever, and every failure is ignored.
 *
 * Saved pages stay in the extension; only their sync state is reset.
 *
 * @param timeoutMs how long the best-effort notification may take
 */
export async function disconnect(
  deps: ConnectionDeps = defaultDeps,
  timeoutMs: number = LOGOUT_NOTIFY_TIMEOUT_MS,
): Promise<void> {
  const connection = await getConnection();
  await clearConnection();
  if (!connection) {
    return;
  }
  const { auth } = connection;
  // Every request of the notification is aborted after `timeoutMs`.
  const signal = AbortSignal.timeout(timeoutMs);
  const notify =
    auth.kind === "pocket"
      ? deps.fetch(`${connection.serverUrl}${API_ROUTES.logout}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${auth.token}` },
          signal,
        })
      : endKeycloakSession(auth, auth.clientId, auth.refreshToken, (input, init) =>
          deps.fetch(input, { ...init, signal }),
        );
  // Deliberately not awaited; a failure or timeout is ignored on purpose.
  void Promise.resolve(notify).catch(() => undefined);
}
