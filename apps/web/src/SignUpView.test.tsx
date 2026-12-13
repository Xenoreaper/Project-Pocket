/**
 * Tests of the sign-up flow through the whole app: the button appears only when
 * the server allows registration, client-side checks, server errors, and the
 * automatic login after success. `fetch` is replaced by a fake (test-helpers.ts).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { validateSignUp } from "./SignUpView";
import { installFetch, json } from "./test-helpers";

const FUTURE = "2999-01-01T00:00:00Z";

/** Routes of a server whose sign-up is open or closed. */
function routes(registrationEnabled: boolean) {
  return {
    "GET /api/health": () => json({ status: "ok", version: "0.1.0" }),
    "GET /api/auth/config": () => json({ provider: "local", registrationEnabled, oidc: null }),
  };
}

/** Fill the three fields of the sign-up form. */
function fill(username: string, password: string, repeat: string) {
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: username } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Repeat password"), { target: { value: repeat } });
}

/** Open the sign-up form from the login screen. */
async function openSignUp() {
  fireEvent.click(await screen.findByRole("button", { name: "Create account" }));
  await screen.findByRole("heading", { name: "Create account" });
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

describe("validateSignUp", () => {
  /** The rules mirror RegisterRequest in the backend. */
  it("accepts valid input and names each broken rule", () => {
    expect(validateSignUp("ada.l-1_", "longenough", "longenough")).toEqual({});
    expect(validateSignUp("ab", "longenough", "longenough").username).toMatch(/3 to 64/);
    expect(validateSignUp("a b", "longenough", "longenough").username).toMatch(/letters/);
    expect(validateSignUp("ada", "short", "short").password).toMatch(/8 to 256/);
    expect(validateSignUp("ada", "longenough", "other").repeat).toMatch(/do not match/);
  });
});

describe("sign-up", () => {
  /** With registration closed (or LDAP) the server sends false: no button. */
  it("offers the link only when registration is enabled", async () => {
    const fetchMock = installFetch(routes(false));
    render(<App />);
    await screen.findByRole("button", { name: "Log in" });
    // Wait until the auth config was requested, then let its answer be processed.
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes("auth/config"))).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
  });

  /** A mismatch is caught in the browser: no request, field marked, focus moved. */
  it("shows field errors, marks the field invalid and sends nothing", async () => {
    const fetchMock = installFetch(routes(true));
    render(<App />);
    await openSignUp();

    fill("ada", "longenough", "different");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    const repeat = screen.getByLabelText("Repeat password");
    expect(await screen.findByText("The passwords do not match.")).toBeTruthy();
    expect(repeat.getAttribute("aria-invalid")).toBe("true");
    expect(repeat.getAttribute("aria-describedby")).toBe("signup-repeat-error");
    expect(document.activeElement).toBe(repeat);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("register"))).toBe(false);
  });

  /** The server's 409 text is shown and the user stays on the form. */
  it("shows the server's 409 and stays on the form", async () => {
    installFetch({
      ...routes(true),
      "POST /api/auth/register": () => json({ detail: "This username is taken." }, 409),
    });
    render(<App />);
    await openSignUp();

    fill("ada", "longenough", "longenough");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByText("This username is taken.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Create account" })).toBeTruthy();
  });

  /** The account exists but the automatic login failed: back to the login form. */
  it("goes back to the login form when only the automatic login fails", async () => {
    installFetch({
      ...routes(true),
      "POST /api/auth/register": () => json({ id: "u1", displayName: "ada" }, 201),
      "POST /api/auth/login": () => json({ detail: "boom" }, 500),
    });
    render(<App />);
    await openSignUp();

    fill("ada", "longenough", "longenough");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("heading", { name: "Log in" })).toBeTruthy();
  });

  /** Registration, then the normal login call, then the list. */
  it("registers, logs in directly and shows the list", async () => {
    installFetch({
      ...routes(true),
      "POST /api/auth/register": () => json({ id: "u1", displayName: "ada" }, 201),
      "POST /api/auth/login": () =>
        json({ token: "pkt_new", expiresAt: FUTURE, user: { id: "u1", displayName: "ada" } }),
      "GET /api/items": () => json({ items: [], total: 0 }),
    });
    render(<App />);
    await openSignUp();

    fill("ada", "longenough", "longenough");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("heading", { name: "Your pocket" })).toBeTruthy();
    expect(localStorage.getItem("pocket.session")).toContain("pkt_new");
  });
});
