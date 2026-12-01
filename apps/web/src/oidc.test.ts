/**
 * Tests of the Keycloak helpers: the PKCE encoding and the checks on
 * Keycloak's discovery document. `fetch` is faked, so no network is used.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { base64Url, createPkcePair, discoverEndpoints, OidcError } from "./oidc";
import { installFetch, json } from "./test-helpers";

const ISSUER = "https://keycloak.example.org/realms/pocket";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PKCE", () => {
  it("encodes base64url without padding and without + and /", () => {
    // 0xfb 0xff 0xfe is "+//+" in plain base64; base64url writes "-__-".
    expect(base64Url(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe("-__-");
    expect(base64Url(new Uint8Array([1]))).toBe("AQ");
  });

  it("makes a challenge that is the SHA-256 of the verifier", async () => {
    const { verifier, challenge } = await createPkcePair();

    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    expect(challenge).toBe(base64Url(new Uint8Array(digest)));
    expect(verifier.length).toBeGreaterThanOrEqual(43); // RFC 7636 minimum
  });
});

describe("discoverEndpoints", () => {
  /** A discovery document with the given overrides. */
  function discoveryDocument(overrides: Record<string, unknown> = {}) {
    return {
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/auth`,
      token_endpoint: `${ISSUER}/token`,
      ...overrides,
    };
  }
  const route = `GET ${ISSUER}/.well-known/openid-configuration`;

  it("reads the endpoints", async () => {
    installFetch({
      [route]: () => json(discoveryDocument({ revocation_endpoint: `${ISSUER}/revoke` })),
    });

    await expect(discoverEndpoints(ISSUER)).resolves.toEqual({
      authorizationEndpoint: `${ISSUER}/auth`,
      tokenEndpoint: `${ISSUER}/token`,
      revocationEndpoint: `${ISSUER}/revoke`,
    });
  });

  it("rejects a document of another issuer", async () => {
    installFetch({
      [route]: () => json(discoveryDocument({ issuer: "https://evil.example.org" })),
    });

    await expect(discoverEndpoints(ISSUER)).rejects.toBeInstanceOf(OidcError);
  });

  it("rejects endpoints that are not http(s) addresses", async () => {
    installFetch({
      [route]: () => json(discoveryDocument({ authorization_endpoint: "javascript:alert(1)" })),
    });

    await expect(discoverEndpoints(ISSUER)).rejects.toBeInstanceOf(OidcError);
  });
});
