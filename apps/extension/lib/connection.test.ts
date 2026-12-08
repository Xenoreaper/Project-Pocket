/**
 * Tests for the server connection.
 *
 * A fake `fetch` plays the Pocket server (and Keycloak where needed); storage
 * is WXT's in-memory fake browser. The answers are shaped like the real
 * backend's, so the shared guards accept them as in production.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import {
  CONNECTION_KEY,
  ConnectionError,
  disconnect,
  fetchAuthConfig,
  getAccessToken,
  getConnection,
  isUnencrypted,
  loginWithKeycloakAccount,
  loginWithPassword,
  normalizeServerUrl,
  originPattern,
  requestAccess,
  type ServerConnection,
} from "./connection";

const SERVER = "https://pocket.example.org";
const ISSUER = "https://auth.example.org/realms/pocket";
const NOW = Date.parse("2026-11-27T10:00:00Z");
const USER = { id: "u1", displayName: "anna" };

/** Build a fetch Response with a JSON body. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * A fake `fetch` that answers by URL ending. Each value is a Response, or a
 * function for answers that depend on the request.
 */
function fakeFetch(routes: Record<string, Response | ((init?: RequestInit) => Response)>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const match = Object.keys(routes).find((ending) => url.endsWith(ending));
    if (!match) return json({ detail: "Not Found" }, 404);
    const route = routes[match];
    // `clone` lets several calls read the same prepared Response.
    return typeof route === "function" ? route(init) : (route as Response).clone();
  });
}

/** Dependencies with a fake fetch and a fixed clock. */
function deps(fetchMock: ReturnType<typeof fakeFetch>, now = NOW) {
  return { fetch: fetchMock as unknown as typeof fetch, now: () => now };
}

/** Store a connection directly, as a previous login would have. */
async function storeConnection(auth: ServerConnection["auth"]): Promise<void> {
  const connection: ServerConnection = {
    serverUrl: SERVER,
    provider: auth.kind === "keycloak" ? "keycloak" : "local",
    user: USER,
    auth,
    connectedAt: new Date(NOW).toISOString(),
  };
  await fakeBrowser.storage.local.set({ [CONNECTION_KEY]: connection });
}

/** A Keycloak login stored with the given access-token expiry. */
function keycloakAuth(accessExpiresAt: number): ServerConnection["auth"] {
  return {
    kind: "keycloak",
    clientId: "project-pocket",
    tokenEndpoint: `${ISSUER}/protocol/openid-connect/token`,
    endSessionEndpoint: `${ISSUER}/protocol/openid-connect/logout`,
    accessToken: "old-access",
    accessExpiresAt,
    refreshToken: "old-refresh",
    refreshExpiresAt: null,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("normalizeServerUrl", () => {
  it.each([
    ["pocket.example.org", "https://pocket.example.org"],
    ["  https://pocket.example.org/  ", "https://pocket.example.org"],
    ["http://localhost:3000", "http://localhost:3000"],
    ["https://example.org/pocket/", "https://example.org/pocket"],
  ])("turns %j into %j", (raw, expected) => {
    expect(normalizeServerUrl(raw)).toBe(expected);
  });

  it.each(["", "ftp://example.org", "https://user:pw@example.org", "https://example.org/?x=1"])(
    "rejects %j",
    (raw) => {
      expect(() => normalizeServerUrl(raw)).toThrow(ConnectionError);
    },
  );
});

describe("permissions", () => {
  it("asks only for the origins of the given addresses", async () => {
    // The browser types list a callback and a promise variant of `request`;
    // the code uses the promise one, so the spy is typed as that.
    const permissions = fakeBrowser.permissions as unknown as {
      request: (permissions: { origins: string[] }) => Promise<boolean>;
    };
    const request = vi.spyOn(permissions, "request").mockResolvedValue(true);

    await expect(requestAccess([SERVER, ISSUER])).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith({
      origins: ["https://pocket.example.org/*", "https://auth.example.org/*"],
    });
  });

  it("builds a pattern from the origin, ignoring the path", () => {
    expect(originPattern("https://example.org/pocket")).toBe("https://example.org/*");
  });

  it("warns about http except on the own machine", () => {
    expect(isUnencrypted("http://192.168.0.10:3000")).toBe(true);
    expect(isUnencrypted("http://localhost:3000")).toBe(false);
    expect(isUnencrypted(SERVER)).toBe(false);
  });
});

describe("fetchAuthConfig", () => {
  it("returns the server's login options", async () => {
    const config = { provider: "ldap", registrationEnabled: false, oidc: null };

    await expect(
      fetchAuthConfig(SERVER, deps(fakeFetch({ "/api/auth/config": json(config) }))),
    ).resolves.toEqual(config);
  });

  it("recognises an address that is not a Pocket server", async () => {
    const failure = fetchAuthConfig(SERVER, deps(fakeFetch({ "/api/auth/config": json({}) })));

    await expect(failure).rejects.toThrow(/not a compatible Pocket server/);
  });

  it("reports an unreachable server as a network problem", async () => {
    const failing = { fetch: vi.fn().mockRejectedValue(new TypeError("Failed")), now: () => NOW };

    await expect(fetchAuthConfig(SERVER, failing)).rejects.toMatchObject({ kind: "network" });
  });
});

describe("loginWithPassword", () => {
  const loginAnswer = { token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z", user: USER };

  it("stores the connection after a successful login", async () => {
    const fetchMock = fakeFetch({ "/api/auth/login": json(loginAnswer) });

    const connection = await loginWithPassword(
      SERVER,
      "ldap",
      { username: "anna", password: "secret" },
      deps(fetchMock),
    );

    expect(connection.auth).toEqual({
      kind: "pocket",
      token: "pkt_abc",
      expiresAt: "2026-12-27T10:00:00Z",
    });
    expect(await getConnection()).toEqual(connection);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as unknown;
    expect(body).toEqual({ username: "anna", password: "secret" });
  });

  it("does not store the password", async () => {
    await loginWithPassword(
      SERVER,
      "local",
      { username: "anna", password: "secret" },
      deps(fakeFetch({ "/api/auth/login": json(loginAnswer) })),
    );

    expect(JSON.stringify(await fakeBrowser.storage.local.get(null))).not.toContain("secret");
  });

  it("shows the server's message for a wrong password", async () => {
    const failure = loginWithPassword(
      SERVER,
      "local",
      { username: "anna", password: "wrong" },
      deps(fakeFetch({ "/api/auth/login": json({ detail: "Wrong username or password." }, 401) })),
    );

    await expect(failure).rejects.toMatchObject({
      kind: "auth",
      message: "Wrong username or password.",
    });
    expect(await getConnection()).toBeUndefined();
  });
});

describe("loginWithKeycloakAccount", () => {
  it("logs in, checks the token with the server and stores the Keycloak tokens", async () => {
    const fetchMock = fakeFetch({
      "/.well-known/openid-configuration": json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
        token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
      }),
      "/protocol/openid-connect/token": json({
        access_token: "kc-access",
        expires_in: 300,
        refresh_token: "kc-refresh",
        refresh_expires_in: 0,
      }),
      "/api/auth/me": json(USER),
    });
    // The "login window" answers with whatever state the login URL carried.
    const launchWebAuthFlow = vi.fn(async ({ url }: { url: string }) => {
      const state = new URL(url).searchParams.get("state") ?? "";
      return `https://id.chromiumapp.org/?code=c&state=${state}`;
    });

    const connection = await loginWithKeycloakAccount(
      SERVER,
      { issuer: ISSUER, clientId: "project-pocket" },
      deps(fetchMock),
      { launchWebAuthFlow, redirectUri: "https://id.chromiumapp.org/" },
    );

    expect(connection.provider).toBe("keycloak");
    expect(connection.auth).toMatchObject({
      kind: "keycloak",
      accessToken: "kc-access",
      accessExpiresAt: NOW + 300_000,
      endSessionEndpoint: null,
    });
    const meCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/api/auth/me"));
    expect(meCall?.[1]?.headers).toEqual({ Authorization: "Bearer kc-access" });
  });

  it("turns a cancelled login into an auth error", async () => {
    const fetchMock = fakeFetch({
      "/.well-known/openid-configuration": json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/auth`,
        token_endpoint: `${ISSUER}/token`,
      }),
    });

    const failure = loginWithKeycloakAccount(
      SERVER,
      { issuer: ISSUER, clientId: "project-pocket" },
      deps(fetchMock),
      { launchWebAuthFlow: vi.fn().mockResolvedValue(undefined), redirectUri: "https://x/" },
    );

    await expect(failure).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("getAccessToken", () => {
  it("fails when not connected", async () => {
    await expect(getAccessToken(deps(fakeFetch({})))).rejects.toMatchObject({ kind: "auth" });
  });

  it("returns a valid Pocket token as it is", async () => {
    await storeConnection({ kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" });

    await expect(getAccessToken(deps(fakeFetch({})))).resolves.toMatchObject({ token: "pkt_abc" });
  });

  it("forgets an expired Pocket login", async () => {
    await storeConnection({ kind: "pocket", token: "pkt_abc", expiresAt: "2026-11-01T00:00:00Z" });

    await expect(getAccessToken(deps(fakeFetch({})))).rejects.toMatchObject({ kind: "auth" });
    expect(await getConnection()).toBeUndefined();
  });

  it("keeps a Keycloak token that is valid for more than 30 seconds", async () => {
    await storeConnection(keycloakAuth(NOW + 60_000));
    const fetchMock = fakeFetch({});

    await expect(getAccessToken(deps(fetchMock))).resolves.toMatchObject({ token: "old-access" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renews a Keycloak token shortly before it expires", async () => {
    await storeConnection(keycloakAuth(NOW + 10_000));
    const fetchMock = fakeFetch({
      "/token": json({ access_token: "new-access", expires_in: 300, refresh_token: "new-refresh" }),
    });

    const { token } = await getAccessToken(deps(fetchMock));

    expect(token).toBe("new-access");
    expect((await getConnection())?.auth).toMatchObject({
      accessToken: "new-access",
      refreshToken: "new-refresh",
    });
  });

  it("forgets the login when Keycloak refuses the refresh token", async () => {
    await storeConnection(keycloakAuth(NOW - 1));

    const failure = getAccessToken(deps(fakeFetch({ "/token": json({}, 400) })));

    await expect(failure).rejects.toMatchObject({ kind: "auth" });
    expect(await getConnection()).toBeUndefined();
  });

  it("keeps the login when Keycloak is only unreachable", async () => {
    await storeConnection(keycloakAuth(NOW - 1));
    const offline = { fetch: vi.fn().mockRejectedValue(new TypeError("offline")), now: () => NOW };

    await expect(getAccessToken(offline)).rejects.toMatchObject({ kind: "network" });
    expect(await getConnection()).toBeDefined();
  });
});

describe("disconnect", () => {
  it("logs out at the server and forgets the connection", async () => {
    await storeConnection({ kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" });
    const fetchMock = fakeFetch({ "/api/auth/logout": new Response(null, { status: 204 }) });

    await disconnect(deps(fetchMock));

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({ Authorization: "Bearer pkt_abc" });
    expect(await getConnection()).toBeUndefined();
  });

  it("revokes the Keycloak refresh token on logout", async () => {
    await storeConnection({
      ...keycloakAuth(NOW + 60_000),
      revocationEndpoint: `${ISSUER}/protocol/openid-connect/revoke`,
    } as ServerConnection["auth"]);
    const fetchMock = fakeFetch({ "/revoke": new Response(null, { status: 200 }) });

    await disconnect(deps(fetchMock));

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    const body = new URLSearchParams(String(init?.body));
    expect(String(url)).toMatch(/\/revoke$/);
    expect(body.get("token")).toBe("old-refresh");
    expect(body.get("token_type_hint")).toBe("refresh_token");
    expect(await getConnection()).toBeUndefined();
  });

  it("ends the session of an older stored login without a revocation endpoint", async () => {
    await storeConnection(keycloakAuth(NOW + 60_000));
    const fetchMock = fakeFetch({ "/logout": new Response(null, { status: 204 }) });

    await disconnect(deps(fetchMock));

    const body = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.get("refresh_token")).toBe("old-refresh");
    expect(await getConnection()).toBeUndefined();
  });

  it("logs out locally even when the server is offline", async () => {
    await storeConnection({ kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" });
    const offline = { fetch: vi.fn().mockRejectedValue(new TypeError("offline")), now: () => NOW };

    await disconnect(offline);

    expect(await getConnection()).toBeUndefined();
  });

  it.each(["pocket", "keycloak"] as const)(
    "does not wait for a %s server that never answers",
    async (kind) => {
      await fakeBrowser.storage.local.set({ "pocket:v1:page:p1": { id: "p1" } });
      await storeConnection(
        kind === "pocket"
          ? { kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" }
          : keycloakAuth(NOW + 60_000),
      );
      // A server that never answers: the promise only ends when the request is aborted.
      const hanging = vi.fn(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      );

      // 50 ms timeout instead of 5 s keeps the test fast and lets us see the abort.
      await disconnect({ fetch: hanging as unknown as typeof fetch, now: () => NOW }, 50);

      // Logged out already, saved pages untouched, and the request got a signal.
      expect(await getConnection()).toBeUndefined();
      expect(await fakeBrowser.storage.local.get("pocket:v1:page:p1")).toEqual({
        "pocket:v1:page:p1": { id: "p1" },
      });
      expect(hanging).toHaveBeenCalledTimes(1);
      const signal = hanging.mock.calls[0]?.[1]?.signal;
      expect(signal).toBeInstanceOf(AbortSignal);
      await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    },
  );

  it("never touches saved pages", async () => {
    await fakeBrowser.storage.local.set({ "pocket:v1:page:p1": { id: "p1" } });
    await storeConnection({ kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" });

    await disconnect(deps(fakeFetch({})));

    expect(await fakeBrowser.storage.local.get("pocket:v1:page:p1")).toEqual({
      "pocket:v1:page:p1": { id: "p1" },
    });
  });
});
