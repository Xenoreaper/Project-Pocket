/**
 * Tests of the accessibility behaviour added in issue #16: landmarks and heading
 * order, live regions for loading/empty/error states, focus management (detail view,
 * back to the list, paging, edit form, shopping list) and the `aria-*` attributes of
 * invalid form fields. They run through the whole `App` with a fake `fetch`
 * (see `test-helpers.ts`), so nothing touches the network.
 */
import type { Recipe } from "@project-pocket/shared/api";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { installFetch, json, makeItem } from "./test-helpers";

/** A small recipe for the detail view. */
const RECIPE: Recipe = {
  name: "Pasta",
  description: null,
  image: null,
  ingredients: ["200 g spaghetti"],
  steps: [{ text: "Boil.", section: null }],
  recipeYield: null,
  prepTime: null,
  cookTime: null,
  totalTime: null,
  source: "script",
};

/** Log in as an earlier visit would have left it. */
function storeSession() {
  localStorage.setItem(
    "pocket.session",
    JSON.stringify({
      kind: "pocket",
      token: "pkt_stored",
      expiresAt: "2999-01-01T00:00:00Z",
      displayName: "Ada",
    }),
  );
}

/** Serve one item "Pasta" (with a recipe) and open its detail view. */
async function openPasta() {
  storeSession();
  installFetch({
    "GET /api/items": () =>
      json({ items: [makeItem({ id: "a", title: "Pasta", extractionStatus: "ok" })], total: 1 }),
    "GET /api/items/a/recipe": () => json({ status: "ok", recipe: RECIPE, error: null }),
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("landmarks and headings", () => {
  /** Test: has a header, a main landmark that the skip link points to, and a footer. */
  it("has a header, a main landmark that the skip link points to, and a footer", () => {
    installFetch({
      "GET /api/auth/config": () => json({ oidc: null }),
      "GET /api/health": () => json({ status: "ok", version: "1" }),
    });
    render(<App />);

    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveAttribute("id", "main");
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Skip to the content" })).toHaveAttribute(
      "href",
      "#main",
    );
  });

  /** Test: keeps the heading levels gapless in the list (h1, then h2, then the h3 cards). */
  it("keeps the heading levels gapless in the list (h1, then h2, then the h3 cards)", async () => {
    storeSession();
    installFetch({
      "GET /api/items": () => json({ items: [makeItem({ title: "Pasta" })], total: 1 }),
    });
    render(<App />);
    await screen.findByRole("button", { name: "Details: Pasta" });

    const levels = screen.getAllByRole("heading").map((heading) => heading.tagName);
    expect(levels).toEqual(["H1", "H2", "H3"]);
  });
});

describe("loading, empty and error states", () => {
  /** Test: announces the loading text of the list as a status. */
  it("announces the loading text of the list as a status", async () => {
    storeSession();
    // A request that never answers keeps the list in its loading state.
    installFetch({ "GET /api/items": () => new Promise<Response>(() => {}) });
    render(<App />);

    expect(await screen.findByRole("status")).toHaveTextContent("Loading your pages…");
  });

  /** Test: tells the user how to get out of an empty search result. */
  it("tells the user how to get out of an empty search result", async () => {
    storeSession();
    installFetch({ "GET /api/items": () => json({ items: [], total: 0 }) });
    render(<App />);
    expect(await screen.findByRole("status")).toHaveTextContent("Save a page with the browser");

    // Searching leads to the "no matches" variant, which names the way back.
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "zzz" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/No pages match these filters/),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Reset filters");
    expect(screen.getByRole("button", { name: "Reset filters" })).toBeVisible();
  });

  /** Test: shows a list error as an alert with a Retry button that loads again. */
  it("shows a list error as an alert with a Retry button that loads again", async () => {
    storeSession();
    let calls = 0;
    installFetch({
      "GET /api/items": () =>
        ++calls === 1
          ? json({ detail: "boom" }, 500)
          : json({ items: [makeItem({ title: "Pasta" })], total: 1 }),
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("button", { name: "Details: Pasta" })).toBeVisible();
  });

  /** Test: announces the loading text of the recipe as a status. */
  it("announces the loading text of the recipe as a status", async () => {
    storeSession();
    installFetch({
      "GET /api/items": () => json({ items: [makeItem({ id: "a", title: "Pasta" })], total: 1 }),
      "GET /api/items/a/recipe": () => new Promise<Response>(() => {}),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Loading the recipe…");
  });

  /** Test: shows a recipe error as an alert with a Retry button. */
  it("shows a recipe error as an alert with a Retry button", async () => {
    storeSession();
    installFetch({
      "GET /api/items": () => json({ items: [makeItem({ id: "a", title: "Pasta" })], total: 1 }),
      "GET /api/items/a/recipe": () => json({ detail: "boom" }, 500),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});

describe("focus management", () => {
  /** Test: moves focus to the title when the detail view opens. */
  it("moves focus to the title when the detail view opens", async () => {
    await openPasta();

    const heading = await screen.findByRole("heading", { level: 2, name: "Pasta" });
    expect(heading).toHaveFocus();
  });

  /** Test: returns focus to the Details button of the item when going back to the list. */
  it("returns focus to the Details button of the item when going back to the list", async () => {
    await openPasta();
    await screen.findByRole("heading", { level: 3, name: "Pasta" });

    fireEvent.click(screen.getByRole("button", { name: "Back to the list" }));

    const button = await screen.findByRole("button", { name: "Details: Pasta" });
    expect(button).toHaveFocus();
  });

  /** Test: moves focus to the results heading after paging. */
  it("moves focus to the results heading after paging", async () => {
    storeSession();
    const many = Array.from({ length: 20 }, (_, index) =>
      makeItem({ id: `i${index}`, title: `Item ${index}` }),
    );
    installFetch({ "GET /api/items": () => json({ items: many, total: 25 }) });
    render(<App />);
    await screen.findByRole("button", { name: "Details: Item 0" });

    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    // 3 s instead of the default 1 s: the page reloads 20 cards before the focus moves,
    // which took 1.2 s on a slow CI runner (PR #64) although it is fast locally.
    await waitFor(
      () =>
        expect(screen.getByRole("heading", { level: 2, name: /Your saved pages/ })).toHaveFocus(),
      { timeout: 3000 },
    );
  });

  /** Test: moves focus to the heading of the shopping list when it appears. */
  it("moves focus to the heading of the shopping list when it appears", async () => {
    storeSession();
    installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", title: "Pasta", extractionStatus: "ok" })], total: 1 }),
      "POST /api/shopping-list": () =>
        json({
          // `group` is required since #57 (ingredient groups in the shopping list).
          lines: [
            {
              amount: null,
              unit: null,
              name: "Salz",
              text: "Salz",
              sources: ["Pasta"],
              group: "Salz",
            },
          ],
          recipes: ["Pasta"],
          skipped: [],
        }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Add to shopping list: Pasta" }));

    fireEvent.click(screen.getByRole("button", { name: "Shopping list (1)" }));

    const heading = await screen.findByRole("heading", { level: 3, name: "Shopping list" });
    await waitFor(() => expect(heading).toHaveFocus());
  });
});

describe("the edit form", () => {
  /** Test: focuses its heading when it opens, and the Edit button again when it closes. */
  it("focuses its heading when it opens, and the Edit button again when it closes", async () => {
    await openPasta();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));

    expect(screen.getByRole("heading", { level: 3, name: "Edit" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
  });

  /** Test: marks an empty recipe name as invalid and focuses it. */
  it("marks an empty recipe name as invalid and focuses it", async () => {
    await openPasta();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Recipe name"), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const field = screen.getByLabelText("Recipe name");
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription("The recipe needs a name.");
    expect(screen.getByRole("alert")).toHaveTextContent("The recipe needs a name.");
  });

  /** Test: points at the first bad time field and leaves the other fields unmarked. */
  it("points at the first bad time field and leaves the other fields unmarked", async () => {
    await openPasta();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Cook time (minutes)"), { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const cook = screen.getByLabelText("Cook time (minutes)");
    await waitFor(() => expect(cook).toHaveFocus());
    expect(cook).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Prep time (minutes)")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("Recipe name")).not.toHaveAttribute("aria-invalid");
  });

  /** Test: moves focus to the error text when the server refuses the save. */
  it("moves focus to the error text when the server refuses the save", async () => {
    storeSession();
    installFetch({
      "GET /api/items": () =>
        json({ items: [makeItem({ id: "a", title: "Pasta", extractionStatus: "ok" })], total: 1 }),
      "GET /api/items/a/recipe": () => json({ status: "ok", recipe: RECIPE, error: null }),
      "PUT /api/items/a/recipe": () => json({ detail: "Recipe is invalid." }, 422),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert).toHaveFocus());
  });
});

describe("login form", () => {
  /** Test: marks both fields invalid and refocuses the username after a failed login. */
  it("marks both fields invalid and refocuses the username after a failed login", async () => {
    installFetch({
      "GET /api/auth/config": () => json({ oidc: null }),
      "GET /api/health": () => json({ status: "ok", version: "1" }),
      "POST /api/auth/login": () => json({ detail: "Wrong username or password." }, 401),
    });
    render(<App />);
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "nope" } });

    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    const alert = await screen.findByRole("alert");
    expect(screen.getByLabelText("Username")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Password")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription(alert.textContent ?? "");
    await waitFor(() => expect(screen.getByLabelText("Username")).toHaveFocus());
  });
});

describe("discard question and backend status", () => {
  /** Test: focuses the safe answer when asking whether to discard an edit. */
  it("focuses the safe answer when asking whether to discard an edit", async () => {
    storeSession();
    installFetch({
      "GET /api/items": () =>
        json({
          items: [makeItem({ id: "a", title: "Pasta", extractionStatus: "done" })],
          total: 1,
        }),
      "GET /api/items/a/recipe": () => json({ status: "done", recipe: RECIPE, error: null }),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));

    fireEvent.click(await screen.findByRole("button", { name: "Extract again from the page" }));

    expect(screen.getByRole("button", { name: "Keep my edit" })).toHaveFocus();
  });

  /** Test: shows an unreachable backend as an alert. */
  it("shows an unreachable backend as an alert", async () => {
    installFetch({
      "GET /api/auth/config": () => json({ oidc: null }),
      "GET /api/health": () => json({ detail: "down" }, 500),
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the backend");
  });

  /** Test: forgets the item to refocus after logging out. */
  it("forgets the item to refocus after logging out", async () => {
    await openPasta();
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));
    expect(await screen.findByRole("button", { name: "Details: Pasta" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    // Back at the login screen nothing else holds focus on a stale item.
    expect(screen.queryByRole("button", { name: "Details: Pasta" })).toBeNull();
  });
});

describe("export buttons", () => {
  /** Test: names each card's export group after its recipe. */
  it("names each card's export group after its recipe", async () => {
    storeSession();
    installFetch({
      "GET /api/items": () =>
        json({
          items: [
            makeItem({ id: "a", title: "Pasta", extractionStatus: "ok" }),
            makeItem({ id: "b", title: "Brot", extractionStatus: "ok" }),
          ],
          total: 2,
        }),
    });
    render(<App />);

    const group = await screen.findByRole("group", { name: "Export: Brot" });

    expect(within(group).getByRole("button", { name: "CSV" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Export: Pasta" })).toBeVisible();
  });
});
