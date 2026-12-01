/**
 * Tests of the session helpers: renewing a Keycloak token shortly before it
 * expires, a refused refresh token, and revoking tokens on logout.
 * `fetch` is faked, so no network is used.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFetch, json } from "./test-helpers";
import { OidcError } from "./oidc";
import { AuthExpiredError } from "./pocketApi";
import { endSession, getValidToken, REFRESH_MARGIN_MS, type Session } from "./session";

const TOKEN_URL = "https://keycloak.example.org/token";
const REVOKE_URL = "https://keycloak.example.org/revoke";
const NOW = 1_000_000;

/** A Keycloak session whose access token expires at `accessExpiresAt`. */
function keycloakSession(accessExpiresAt: number): Session {
  return {
    kind: "keycloak",
    clientId: "pocket",
    tokenEndpoint: TOKEN_URL,
    revocationEndpoint: REVOKE_URL,
    tokens: { accessToken: "old-access", accessExpiresAt, refreshToken: "old-refresh" },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getValidToken", () => {
  it("keeps a Keycloak token that is not close to expiry", async () => {
    const fetchMock = installFetch({});
    const session = keycloakSession(NOW + REFRESH_MARGIN_MS + 1000);

    const result = await getValidToken(session, () => NOW);

    expect(result.token).toBe("old-access");
    expect(result.session).toBe(session);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renews the token with the refresh token shortly before it expires", async () => {
    let body = "";
    installFetch({
      [`POST ${TOKEN_URL}`]: (_url, init) => {
        body = String(init?.body);
        return json({ access_token: "new-access", expires_in: 300, refresh_token: "new-refresh" });
      },
    });

    const result = await getValidToken(keycloakSession(NOW + REFRESH_MARGIN_MS - 1), () => NOW);

    expect(new URLSearchParams(body).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(body).get("refresh_token")).toBe("old-refresh");
    expect(result.token).toBe("new-access");
    // The new (rotated) refresh token replaces the old one in the session.
    expect(result.session).toMatchObject({
      kind: "keycloak",
      tokens: { accessExpiresAt: NOW + 300_000, refreshToken: "new-refresh" },
    });
  });

  it("treats a refused refresh token as an expired login", async () => {
    installFetch({ [`POST ${TOKEN_URL}`]: () => json({ error: "invalid_grant" }, 400) });

    await expect(getValidToken(keycloakSession(NOW - 1), () => NOW)).rejects.toBeInstanceOf(
      AuthExpiredError,
    );
  });

  it("keeps the session when Keycloak is merely unreachable", async () => {
    installFetch({
      [`POST ${TOKEN_URL}`]: () => {
        throw new TypeError("offline");
      },
    });

    const error = await getValidToken(keycloakSession(NOW - 1), () => NOW).catch(
      (caught: unknown) => caught,
    );

    // Not AuthExpiredError: the caller keeps the stored login and offers Retry.
    expect(error).toBeInstanceOf(OidcError);
    expect(error).not.toBeInstanceOf(AuthExpiredError);
  });

  it("rejects an expired Pocket token without calling the server", async () => {
    const fetchMock = installFetch({});
    const session: Session = {
      kind: "pocket",
      token: "pkt_x",
      expiresAt: new Date(NOW - 1).toISOString(),
      displayName: "Ada",
    };

    await expect(getValidToken(session, () => NOW)).rejects.toBeInstanceOf(AuthExpiredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("endSession", () => {
  it("revokes the Keycloak refresh token", async () => {
    let body = "";
    installFetch({
      [`POST ${REVOKE_URL}`]: (_url, init) => {
        body = String(init?.body);
        return new Response(null, { status: 200 });
      },
    });

    await endSession(keycloakSession(NOW));

    const form = new URLSearchParams(body);
    expect(form.get("token")).toBe("old-refresh");
    expect(form.get("token_type_hint")).toBe("refresh_token");
    expect(form.get("client_id")).toBe("pocket");
  });

  it("does not throw when the server is down", async () => {
    installFetch({
      [`POST ${REVOKE_URL}`]: () => {
        throw new TypeError("offline");
      },
    });

    await expect(endSession(keycloakSession(NOW))).resolves.toBeUndefined();
  });
});
