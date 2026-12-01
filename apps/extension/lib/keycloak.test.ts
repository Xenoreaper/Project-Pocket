/**
 * Tests for the Keycloak login (PKCE).
 *
 * A fake `fetch` plays Keycloak, and a fake `launchWebAuthFlow` plays the
 * user's login window: it reads the login URL and "redirects" back with a code.
 * The PKCE check below is the same one Keycloak does, so a wrong challenge or
 * verifier would fail here too.
 */
import { describe, expect, it, vi } from "vitest";
import {
  KeycloakError,
  base64Url,
  buildAuthorizationUrl,
  createPkcePair,
  loginWithKeycloak,
  readAuthorizationCode,
  refreshKeycloakTokens,
} from "./keycloak";

const ISSUER = "https://auth.example.org/realms/pocket";
const REDIRECT_URI = "https://abc.chromiumapp.org/";
const NOW = Date.parse("2026-11-27T10:00:00Z");

/** Build a fetch Response with a JSON body. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** SHA-256 + base64url, as Keycloak checks a PKCE verifier. */
async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/**
 * A fake Keycloak. It remembers the challenge from the login URL and only
 * issues tokens if the code exchange sends the matching verifier.
 */
function fakeKeycloak(options: { discoveryIssuer?: string; tokenStatus?: number } = {}) {
  let rememberedChallenge = "";
  const requests: { url: string; form?: URLSearchParams }[] = [];

  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const form = typeof init?.body === "string" ? new URLSearchParams(init.body) : undefined;
    requests.push({ url, form });
    if (url.endsWith("/.well-known/openid-configuration")) {
      return json({
        issuer: options.discoveryIssuer ?? ISSUER,
        authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
        token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
        end_session_endpoint: `${ISSUER}/protocol/openid-connect/logout`,
      });
    }
    if (url.endsWith("/token")) {
      if (options.tokenStatus) return json({ error: "invalid_grant" }, options.tokenStatus);
      const verifier = form?.get("code_verifier");
      if (form?.get("grant_type") === "authorization_code") {
        if (!verifier || (await challengeFor(verifier)) !== rememberedChallenge) {
          return json({ error: "invalid_grant" }, 400);
        }
      }
      return json({
        access_token: "access-1",
        expires_in: 300,
        refresh_token: "refresh-1",
        refresh_expires_in: 1800,
      });
    }
    return json({}, 404);
  });

  // The "login window": take the URL Keycloak would show, answer with a code.
  const launchWebAuthFlow = vi.fn(async ({ url }: { url: string }) => {
    const params = new URL(url).searchParams;
    rememberedChallenge = params.get("code_challenge") ?? "";
    return `${REDIRECT_URI}?code=the-code&state=${params.get("state") ?? ""}`;
  });

  return { fetch, launchWebAuthFlow, requests };
}

/** Dependencies for `loginWithKeycloak` around a fake Keycloak. */
function depsFor(keycloak: ReturnType<typeof fakeKeycloak>) {
  return {
    fetch: keycloak.fetch as unknown as typeof fetch,
    launchWebAuthFlow: keycloak.launchWebAuthFlow,
    redirectUri: REDIRECT_URI,
    now: () => NOW,
  };
}

describe("PKCE helpers", () => {
  it("creates a challenge that is the SHA-256 of the verifier", async () => {
    const { verifier, challenge } = await createPkcePair();

    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(await challengeFor(verifier));
  });

  it("creates a new random verifier every time", async () => {
    const first = await createPkcePair();
    const second = await createPkcePair();

    expect(first.verifier).not.toBe(second.verifier);
  });

  it("builds a login URL with everything Keycloak needs", () => {
    const url = new URL(
      buildAuthorizationUrl(`${ISSUER}/protocol/openid-connect/auth`, {
        clientId: "project-pocket",
        redirectUri: REDIRECT_URI,
        state: "s1",
        challenge: "c1",
      }),
    );

    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "project-pocket",
      redirect_uri: REDIRECT_URI,
      scope: "openid offline_access",
      state: "s1",
      code_challenge: "c1",
      code_challenge_method: "S256",
    });
  });
});

describe("readAuthorizationCode", () => {
  it("returns the code when the state matches", () => {
    expect(readAuthorizationCode(`${REDIRECT_URI}?code=abc&state=s1`, "s1")).toBe("abc");
  });

  it("rejects an answer that belongs to another login attempt", () => {
    expect(() => readAuthorizationCode(`${REDIRECT_URI}?code=abc&state=other`, "s1")).toThrow(
      KeycloakError,
    );
  });

  it("reports Keycloak's own error", () => {
    expect(() =>
      readAuthorizationCode(
        `${REDIRECT_URI}?error=access_denied&error_description=User+said+no&state=s1`,
        "s1",
      ),
    ).toThrow(/User said no/);
  });

  it("rejects an answer without code", () => {
    expect(() => readAuthorizationCode(`${REDIRECT_URI}?state=s1`, "s1")).toThrow(KeycloakError);
  });
});

describe("loginWithKeycloak", () => {
  const oidc = { issuer: ISSUER, clientId: "project-pocket" };

  it("logs in and returns tokens with absolute expiry times", async () => {
    const keycloak = fakeKeycloak();

    const { tokens, endpoints } = await loginWithKeycloak(oidc, depsFor(keycloak));

    expect(tokens).toEqual({
      accessToken: "access-1",
      accessExpiresAt: NOW + 300_000,
      refreshToken: "refresh-1",
      refreshExpiresAt: NOW + 1_800_000,
    });
    expect(endpoints.endSessionEndpoint).toBe(`${ISSUER}/protocol/openid-connect/logout`);
  });

  it("sends the redirect address and the verifier in the code exchange", async () => {
    const keycloak = fakeKeycloak();

    await loginWithKeycloak(oidc, depsFor(keycloak));

    const exchange = keycloak.requests.find((request) => request.url.endsWith("/token"));
    expect(exchange?.form?.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(exchange?.form?.get("code")).toBe("the-code");
    expect(exchange?.form?.get("client_id")).toBe("project-pocket");
  });

  it("refuses a discovery document of another issuer", async () => {
    const keycloak = fakeKeycloak({ discoveryIssuer: "https://evil.example.org/realms/pocket" });

    await expect(loginWithKeycloak(oidc, depsFor(keycloak))).rejects.toThrow(KeycloakError);
    expect(keycloak.launchWebAuthFlow).not.toHaveBeenCalled();
  });

  it("reports a closed login window as a cancelled login", async () => {
    const keycloak = fakeKeycloak();
    keycloak.launchWebAuthFlow.mockRejectedValueOnce(new Error("The user did not approve access."));

    await expect(loginWithKeycloak(oidc, depsFor(keycloak))).rejects.toThrow(/cancelled/);
  });

  it("reports an unreachable Keycloak", async () => {
    const deps = { ...depsFor(fakeKeycloak()), fetch: vi.fn().mockRejectedValue(new TypeError()) };

    await expect(loginWithKeycloak(oidc, deps)).rejects.toMatchObject({ unreachable: true });
  });
});

describe("token errors", () => {
  it("names the origin to allow when Keycloak refuses it", async () => {
    const fetchMock = vi.fn(async () => json({ error: "Invalid origin" }, 403));

    const failure = refreshKeycloakTokens(`${ISSUER}/token`, "project-pocket", "r", {
      fetch: fetchMock as unknown as typeof fetch,
      now: () => NOW,
    });

    await expect(failure).rejects.toThrow(/Web origins/);
  });
});

describe("refreshKeycloakTokens", () => {
  it("returns new tokens for a valid refresh token", async () => {
    const keycloak = fakeKeycloak();

    const tokens = await refreshKeycloakTokens(
      `${ISSUER}/protocol/openid-connect/token`,
      "project-pocket",
      "refresh-0",
      { fetch: keycloak.fetch as unknown as typeof fetch, now: () => NOW },
    );

    expect(tokens.accessToken).toBe("access-1");
    expect(keycloak.requests[0]?.form?.get("refresh_token")).toBe("refresh-0");
  });

  it("marks a refused refresh token as reachable, so the user logs in again", async () => {
    const keycloak = fakeKeycloak({ tokenStatus: 400 });

    const failure = refreshKeycloakTokens(`${ISSUER}/token`, "project-pocket", "old", {
      fetch: keycloak.fetch as unknown as typeof fetch,
      now: () => NOW,
    });

    await expect(failure).rejects.toMatchObject({ name: "KeycloakError", unreachable: false });
  });
});
