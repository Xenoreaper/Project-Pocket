/**
 * Tests of the whole web app: login, list, paging, logout, expired tokens and
 * the Keycloak redirect. Every test replaces `fetch` with a fake (see
 * `test-helpers.ts`), so nothing touches the network.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import App from "./App";
import { PAGE_SIZE } from "./ItemList";
import { headerOf, installFetch, json, makeItem } from "./test-helpers";

const ISSUER = "https://keycloak.example.org/realms/pocket";
const FUTURE = "2999-01-01T00:00:00Z";

/** Routes every test needs: health and the auth config of a plain server. */
function baseRoutes(oidc: { issuer: string; clientId: string } | null = null) {
  return {
    "GET /api/health": () => json({ status: "ok", version: "0.1.0" }),
    "GET /api/auth/config": () =>
      json({ provider: oidc ? "keycloak" : "local", registrationEnabled: false, oidc }),
  };
}

/** Store a Pocket session as an earlier visit would have. */
function storePocketSession(expiresAt = FUTURE) {
  localStorage.setItem(
    "pocket.session",
    JSON.stringify({ kind: "pocket", token: "pkt_stored", expiresAt, displayName: "Ada" }),
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("login with username and password", () => {
  it("logs in, stores the token and shows the list", async () => {
    const fetchMock = installFetch({
      ...baseRoutes(),
      "POST /api/auth/login": () =>
        json({
          token: "pkt_new",
          expiresAt: FUTURE,
          user: { id: "u1", displayName: "Ada" },
        }),
      "GET /api/items": () => json({ items: [makeItem()], total: 1 }),
    });
    render(<App />);

    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    expect(await screen.findByText("Pasta")).toBeInTheDocument();
    // The credentials went to the server as JSON.
    const loginCall = fetchMock.mock.calls.find(([url]) => url === "/api/auth/login");
    expect(JSON.parse(String(loginCall?.[1]?.body))).toEqual({
      username: "ada",
      password: "secret",
    });
    // The list request carried the new token, and the session was stored.
    const itemsCall = fetchMock.mock.calls.find(([url]) => String(url).startsWith("/api/items"));
    expect(headerOf(itemsCall?.[1], "Authorization")).toBe("Bearer pkt_new");
    expect(localStorage.getItem("pocket.session")).toContain("pkt_new");
  });

  it("shows the server's message for a wrong password and stays on the form", async () => {
    installFetch({
      ...baseRoutes(),
      "POST /api/auth/login": () => json({ detail: "Invalid username or password." }, 401),
    });
    render(<App />);

    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid username or password.");
    expect(screen.getByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
  });

  it("says so when the server cannot be reached", async () => {
    installFetch({
      ...baseRoutes(),
      "POST /api/auth/login": () => {
        throw new TypeError("network down");
      },
    });
    render(<App />);

    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be reached/i);
  });

  it("hides the Keycloak button when the server does not announce it", async () => {
    installFetch(baseRoutes());
    render(<App />);

    await screen.findByLabelText("Username");
    // Wait until the config request had its chance to show the button.
    await screen.findByText(/backend is healthy/i);
    expect(screen.queryByRole("button", { name: /keycloak/i })).not.toBeInTheDocument();
  });
});

describe("list of synced pages", () => {
  it("shows title, site, category and tags, and links only to http(s) pages", async () => {
    storePocketSession();
    installFetch({
      "GET /api/items": () =>
        json({
          items: [
            makeItem({ id: "a", title: "Pasta" }),
            makeItem({ id: "b", title: "Evil", url: "javascript:alert(1)", siteName: null }),
          ],
          total: 2,
        }),
    });
    render(<App />);

    const link = await screen.findByRole("link", { name: "Pasta" });
    expect(link).toHaveAttribute("href", "https://example.org/pasta");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText(/Example Kitchen/)).toBeInTheDocument();
    expect(screen.getAllByText("Recipes")).toHaveLength(2);
    expect(screen.getAllByText("dinner")).toHaveLength(2);
    // A javascript: address is shown as plain text, never as a link.
    expect(screen.getByText("Evil")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Evil" })).not.toBeInTheDocument();
  });

  it("explains an empty list", async () => {
    storePocketSession();
    installFetch({ "GET /api/items": () => json({ items: [], total: 0 }) });
    render(<App />);

    expect(await screen.findByText(/no synced pages yet/i)).toBeInTheDocument();
  });

  it("pages with limit and offset", async () => {
    storePocketSession();
    const requested: string[] = [];
    installFetch({
      "GET /api/items": (url) => {
        requested.push(url);
        const offset = Number(new URL(url, "http://x").searchParams.get("offset"));
        return json({
          items: [makeItem({ id: `i${offset}`, title: `Item at ${offset}` })],
          total: 45,
        });
      },
    });
    render(<App />);

    expect(await screen.findByText("Item at 0")).toBeInTheDocument();
    expect(screen.getByText(`1–1 of 45`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText(`Item at ${PAGE_SIZE}`)).toBeInTheDocument();
    expect(requested).toEqual([
      `/api/items?limit=${PAGE_SIZE}&offset=0`,
      `/api/items?limit=${PAGE_SIZE}&offset=${PAGE_SIZE}`,
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(await screen.findByText("Item at 0")).toBeInTheDocument();
  });

  it("disables Next on the last page", async () => {
    storePocketSession();
    installFetch({ "GET /api/items": () => json({ items: [makeItem()], total: 1 }) });
    render(<App />);

    await screen.findByText("Pasta");
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("shows an error with a retry button when loading fails", async () => {
    storePocketSession();
    let calls = 0;
    installFetch({
      "GET /api/items": () => {
        calls += 1;
        return calls === 1
          ? json({ detail: "Database is busy" }, 503)
          : json({ items: [makeItem()], total: 1 });
      },
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Database is busy");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Pasta")).toBeInTheDocument();
  });
});

describe("logout and expired tokens", () => {
  it("logs out: forgets the token, tells the server, shows the login", async () => {
    storePocketSession();
    const fetchMock = installFetch({
      ...baseRoutes(),
      "GET /api/items": () => json({ items: [makeItem()], total: 1 }),
      "POST /api/auth/logout": () => new Response(null, { status: 204 }),
    });
    render(<App />);
    await screen.findByText("Pasta");

    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === "/api/auth/logout");
      expect(headerOf(call?.[1], "Authorization")).toBe("Bearer pkt_stored");
    });
  });

  it("goes back to the login when the stored token is past its expiry", async () => {
    storePocketSession("2000-01-01T00:00:00Z");
    const fetchMock = installFetch(baseRoutes());
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/expired/i);
    expect(screen.getByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
    // The expired token was never sent.
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/items"))).toBe(false);
  });

  it("goes back to the login when the server refuses the token", async () => {
    storePocketSession();
    installFetch({
      ...baseRoutes(),
      "GET /api/items": () => json({ detail: "Not authenticated" }, 401),
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/expired/i);
    expect(screen.getByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
  });

  it("keeps the login and offers Retry when Keycloak is unreachable for the renewal", async () => {
    // An access token that has already expired, so the app must renew it first.
    localStorage.setItem(
      "pocket.session",
      JSON.stringify({
        kind: "keycloak",
        clientId: "pocket",
        tokenEndpoint: `${ISSUER}/token`,
        revocationEndpoint: null,
        tokens: { accessToken: "old", accessExpiresAt: 1, refreshToken: "kc-refresh" },
      }),
    );
    installFetch({
      [`POST ${ISSUER}/token`]: () => {
        throw new TypeError("offline");
      },
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be reached/i);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toContain("kc-refresh");
  });

  it("ignores a corrupt stored session", async () => {
    localStorage.setItem("pocket.session", "{not json");
    installFetch(baseRoutes());
    render(<App />);

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
  });
});

describe("login with Keycloak", () => {
  /** Routes of a Keycloak server with a discovery document and a token endpoint. */
  function keycloakRoutes() {
    return {
      ...baseRoutes({ issuer: ISSUER, clientId: "pocket" }),
      [`GET ${ISSUER}/.well-known/openid-configuration`]: () =>
        json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
          token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
          revocation_endpoint: `${ISSUER}/protocol/openid-connect/revoke`,
        }),
    };
  }

  /** Click the button and return the URL the app navigated to. */
  async function startLogin(navigate: Mock<(url: string) => void>) {
    render(<App navigate={navigate} />);
    fireEvent.click(await screen.findByRole("button", { name: "Log in with Keycloak" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    return new URL(String(navigate.mock.calls[0]?.[0]));
  }

  it("starts the redirect with PKCE, offline_access and the app's own address", async () => {
    installFetch(keycloakRoutes());
    const navigate = vi.fn();

    const url = await startLogin(navigate);

    expect(url.origin + url.pathname).toBe(`${ISSUER}/protocol/openid-connect/auth`);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("pocket");
    expect(url.searchParams.get("redirect_uri")).toBe(
      window.location.origin + window.location.pathname,
    );
    expect(url.searchParams.get("scope")).toBe("openid offline_access");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
    expect(url.searchParams.get("state")).toBeTruthy();
    // The verifier waits in sessionStorage for the way back; the challenge
    // (its hash) is the only part that went to Keycloak.
    expect(sessionStorage.getItem("pocket.pendingLogin")).toContain("verifier");
  });

  it("shows an error when Keycloak cannot be reached", async () => {
    installFetch({
      ...baseRoutes({ issuer: ISSUER, clientId: "pocket" }),
      [`GET ${ISSUER}/.well-known/openid-configuration`]: () => json({}, 500),
    });
    render(<App navigate={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "Log in with Keycloak" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/HTTP 500/);
  });

  it("finishes the login when Keycloak redirects back with a code", async () => {
    const tokenBodies: string[] = [];
    const fetchMock = installFetch({
      ...keycloakRoutes(),
      [`POST ${ISSUER}/protocol/openid-connect/token`]: (_url, init) => {
        tokenBodies.push(String(init?.body));
        return json({ access_token: "kc-access", expires_in: 300, refresh_token: "kc-refresh" });
      },
      "GET /api/items": () => json({ items: [makeItem({ title: "From Keycloak" })], total: 1 }),
    });
    // Step 1: leave for Keycloak (remember `state` from the URL we navigate to).
    const navigate = vi.fn();
    const url = await startLogin(navigate);
    const state = url.searchParams.get("state");
    // Step 2: Keycloak sends the browser back; the app starts fresh.
    document.body.innerHTML = "";
    window.history.replaceState(null, "", `/?code=the-code&state=${state}&session_state=x`);
    render(<App />);

    expect(await screen.findByText("From Keycloak")).toBeInTheDocument();
    // The code was exchanged together with the PKCE verifier.
    expect(tokenBodies).toHaveLength(1);
    const form = new URLSearchParams(tokenBodies[0]);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("the-code");
    expect(form.get("code_verifier")).toBeTruthy();
    // The list request used the access token; the code is gone from the address bar.
    const itemsCall = fetchMock.mock.calls.find(([u]) => String(u).startsWith("/api/items"));
    expect(headerOf(itemsCall?.[1], "Authorization")).toBe("Bearer kc-access");
    expect(window.location.search).toBe("");
    expect(localStorage.getItem("pocket.session")).toContain("kc-refresh");
    expect(sessionStorage.getItem("pocket.pendingLogin")).toBeNull();
  });

  it("rejects a callback whose state does not match", async () => {
    installFetch(keycloakRoutes());
    await startLogin(vi.fn());
    document.body.innerHTML = "";
    window.history.replaceState(null, "", "/?code=the-code&state=forged");
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/does not belong/i);
    expect(screen.getByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
  });

  it("shows Keycloak's error when the user cancels there", async () => {
    installFetch(keycloakRoutes());
    const url = await startLogin(vi.fn());
    const state = url.searchParams.get("state");
    document.body.innerHTML = "";
    window.history.replaceState(
      null,
      "",
      `/?error=access_denied&error_description=Denied&state=${state}`,
    );
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Keycloak refused the login: Denied/,
    );
  });
});

describe("recipe export actions", () => {
  /**
   * Replace the browser APIs that a download needs.
   *
   * jsdom has no object URLs and does not navigate on a link click, so tests
   * capture the suggested file name instead of saving anything.
   */
  function stubDownloads() {
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:fake"),
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
    const savedNames: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      savedNames.push(this.download);
    });
    return savedNames;
  }

  /** A file response with the headers the backend sets for a download. */
  function file(filename: string, type: string, body: string): Response {
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": type,
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  it("offers the actions only for items that have a recipe (ok or edited)", async () => {
    storePocketSession();
    installFetch({
      "GET /api/items": () =>
        json({
          items: [
            makeItem({ id: "ok", title: "Recipe", extractionStatus: "ok" }),
            makeItem({ id: "edited", title: "Edited recipe", extractionStatus: "done" }),
            makeItem({ id: "no", title: "Not a recipe", extractionStatus: null }),
          ],
          total: 3,
        }),
    });
    render(<App />);

    const recipe = (await screen.findByText("Recipe")).closest("li");
    const edited = screen.getByText("Edited recipe").closest("li");
    const other = screen.getByText("Not a recipe").closest("li");
    expect(
      within(recipe as HTMLElement).getByRole("button", { name: "Mealie JSON" }),
    ).toBeVisible();
    expect(within(recipe as HTMLElement).getByRole("button", { name: "CSV" })).toBeVisible();
    expect(
      within(recipe as HTMLElement).getByRole("button", { name: "Send to Mealie" }),
    ).toBeVisible();
    // A recipe the user edited has status "done" and is exportable too.
    expect(within(edited as HTMLElement).getByRole("button", { name: "CSV" })).toBeVisible();
    // The "Details" button (#10) stays; only the export buttons are missing.
    expect(within(other as HTMLElement).queryByRole("button", { name: "CSV" })).toBeNull();
    expect(
      within(other as HTMLElement).queryByRole("button", { name: "Send to Mealie" }),
    ).toBeNull();
  });

  it("downloads the Mealie JSON with the server's file name", async () => {
    storePocketSession();
    const savedNames = stubDownloads();
    const fetchMock = installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", extractionStatus: "ok" })], total: 1 }),
      "GET /api/items/a/export/mealie": () =>
        file("tomato-soup.mealie.json", "application/json", '{"@type":"Recipe"}'),
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Mealie JSON" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Mealie JSON downloaded.");
    expect(savedNames).toEqual(["tomato-soup.mealie.json"]);
    const call = fetchMock.mock.calls.find(([url]) => url === "/api/items/a/export/mealie");
    expect(headerOf(call?.[1], "Authorization")).toBe("Bearer pkt_stored");
  });

  it("downloads the CSV of a recipe", async () => {
    storePocketSession();
    const savedNames = stubDownloads();
    installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", extractionStatus: "ok" })], total: 1 }),
      "GET /api/items/a/export/csv": () => file("tomato-soup.csv", "text/csv", "name\r\nSoup\r\n"),
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "CSV" }));

    expect(await screen.findByRole("status")).toHaveTextContent("CSV downloaded.");
    expect(savedNames).toEqual(["tomato-soup.csv"]);
  });

  it("sends the recipe to Mealie and shows the created slug", async () => {
    storePocketSession();
    const fetchMock = installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", extractionStatus: "ok" })], total: 1 }),
      "POST /api/items/a/export/mealie": () => json({ slug: "tomato-soup" }),
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Send to Mealie" }));

    expect(await screen.findByText(/Saved to Mealie as "tomato-soup"/)).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(
      ([url, init]) => url === "/api/items/a/export/mealie" && init?.method === "POST",
    );
    expect(headerOf(call?.[1], "Authorization")).toBe("Bearer pkt_stored");
  });

  it("shows why Mealie refused the push", async () => {
    storePocketSession();
    installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", extractionStatus: "ok" })], total: 1 }),
      "POST /api/items/a/export/mealie": () =>
        json({ detail: "Mealie is not configured on this server." }, 503),
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Send to Mealie" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Mealie is not configured on this server.",
    );
  });

  it("returns to the login when an export is refused", async () => {
    storePocketSession();
    installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", extractionStatus: "ok" })], total: 1 }),
      "GET /api/items/a/export/mealie": () => json({ detail: "Not authenticated" }, 401),
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Mealie JSON" }));

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
  });
});

describe("recipe export session expiry", () => {
  it("returns to the login when the CSV download is refused", async () => {
    storePocketSession();
    installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", extractionStatus: "ok" })], total: 1 }),
      "GET /api/items/a/export/csv": () => json({ detail: "Not authenticated" }, 401),
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "CSV" }));

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
  });

  it("returns to the login when the Mealie push is refused", async () => {
    storePocketSession();
    installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", extractionStatus: "ok" })], total: 1 }),
      "POST /api/items/a/export/mealie": () => json({ detail: "Not authenticated" }, 401),
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Send to Mealie" }));

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
  });
});
