/**
 * Tests of the item detail view: metadata, recipe, missing or failed
 * extraction, unsafe URLs, error with retry, expired login and the way back
 * to the list. They run through `App` (like `App.test.tsx`) with a fake
 * `fetch`, so nothing touches the network.
 */
import type { Recipe } from "@project-pocket/shared/api";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { formatDuration } from "./itemFormat";
import { PAGE_SIZE } from "./ItemList";
import {
  fileResponse,
  headerOf,
  installFetch,
  json,
  makeItem,
  stubDownloads,
} from "./test-helpers";

/** A complete recipe; tests override single fields. */
function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    name: "Spaghetti al Pomodoro",
    description: "A quick tomato pasta.",
    image: "https://example.org/pasta.jpg",
    ingredients: ["200 g spaghetti", "1 can tomatoes"],
    steps: [
      { text: "Boil the pasta.", section: null },
      { text: "Simmer the tomatoes.", section: "Sauce" },
      { text: "Mix everything.", section: "Sauce" },
    ],
    recipeYield: "2 servings",
    prepTime: "PT10M",
    cookTime: "PT1H30M",
    totalTime: "PT1H40M",
    source: "script",
    ...overrides,
  };
}

/** Log in as an earlier visit would have left it. */
function storePocketSession() {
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

/** Render the app with one item in the list and open its details. */
async function openDetails(recipeRoute: () => Response | Promise<Response>, itemOverrides = {}) {
  storePocketSession();
  const fetchMock = installFetch({
    "GET /api/items": () =>
      json({ items: [makeItem({ note: "Use less salt", ...itemOverrides })], total: 1 }),
    "GET /api/items/item-1/recipe": recipeRoute,
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));
  return fetchMock;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("formatDuration", () => {
  it("turns ISO-8601 durations into readable text", () => {
    expect(formatDuration("PT30M")).toBe("30 min");
    expect(formatDuration("PT1H30M")).toBe("1 h 30 min");
    expect(formatDuration("PT2H")).toBe("2 h");
    expect(formatDuration("P1DT12H")).toBe("1 d 12 h");
    expect(formatDuration("PT45S")).toBe("45 s");
  });

  it("returns text it does not understand unchanged", () => {
    expect(formatDuration("about an hour")).toBe("about an hour");
    expect(formatDuration("PT")).toBe("PT");
  });
});

describe("item detail view", () => {
  it("shows metadata and the full recipe", async () => {
    const fetchMock = await openDetails(() =>
      json({ status: "ok", recipe: makeRecipe(), error: null }),
    );

    // Metadata comes from the list item and is there at once.
    expect(screen.getByRole("heading", { name: "Pasta" })).toBeInTheDocument();
    const source = screen.getByRole("link", { name: "Open the original page" });
    expect(source).toHaveAttribute("href", "https://example.org/pasta");
    expect(source).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText(/Example Kitchen/)).toBeInTheDocument();
    expect(screen.getByText("Recipes")).toBeInTheDocument();
    expect(screen.getByText("dinner")).toBeInTheDocument();
    expect(screen.getByText("Use less salt")).toBeInTheDocument();

    // The recipe, with readable times.
    expect(await screen.findByRole("heading", { name: "Spaghetti al Pomodoro" })).toBeVisible();
    expect(screen.getByText("A quick tomato pasta.")).toBeInTheDocument();
    expect(screen.getByText("2 servings")).toBeInTheDocument();
    expect(screen.getByText("10 min")).toBeInTheDocument();
    expect(screen.getByText("1 h 30 min")).toBeInTheDocument();
    expect(screen.getByText("1 h 40 min")).toBeInTheDocument();
    expect(screen.getByAltText("Spaghetti al Pomodoro")).toHaveAttribute(
      "src",
      "https://example.org/pasta.jpg",
    );
    const ingredients = document.querySelectorAll("ul.ingredients li");
    expect([...ingredients].map((li) => li.textContent)).toEqual([
      "200 g spaghetti",
      "1 can tomatoes",
    ]);
    // The section heading is printed once for its two steps.
    expect(screen.getAllByText("Sauce")).toHaveLength(1);
    expect(screen.getByText(/Mix everything\./)).toBeInTheDocument();

    // The request carried the token.
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/recipe"));
    expect(headerOf(call?.[1], "Authorization")).toBe("Bearer pkt_stored");
  });

  it("numbers the steps in an ordered list", async () => {
    await openDetails(() => json({ status: "ok", recipe: makeRecipe(), error: null }));
    await screen.findByRole("heading", { name: "Spaghetti al Pomodoro" });
    const ordered = document.querySelector("ol.steps");
    expect(ordered?.querySelectorAll("li")).toHaveLength(3);
  });

  it("omits missing optional recipe fields", async () => {
    await openDetails(() =>
      json({
        status: "ok",
        recipe: makeRecipe({
          description: null,
          image: null,
          recipeYield: null,
          prepTime: null,
          cookTime: null,
          totalTime: null,
        }),
        error: null,
      }),
    );
    await screen.findByRole("heading", { name: "Spaghetti al Pomodoro" });
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByText("Prep time")).not.toBeInTheDocument();
    expect(screen.queryByText("Yield")).not.toBeInTheDocument();
  });

  it("explains a page without recipe data", async () => {
    await openDetails(() => json({ status: null, recipe: null, error: null }));
    expect(await screen.findByText(/No recipe data found on this page/)).toBeInTheDocument();
    // The metadata is still there.
    expect(screen.getByText("Use less salt")).toBeInTheDocument();
  });

  it("explains a failed extraction", async () => {
    await openDetails(() => json({ status: "failed", recipe: null, error: "no JSON-LD" }), {
      extractionStatus: "failed",
    });
    expect(await screen.findByText(/No recipe data found on this page/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not render an unsafe image or source link", async () => {
    await openDetails(
      () =>
        json({
          status: "ok",
          recipe: makeRecipe({ image: "javascript:alert(1)" }),
          error: null,
        }),
      { url: "javascript:alert(2)" },
    );
    await screen.findByRole("heading", { name: "Spaghetti al Pomodoro" });
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open the original page" })).not.toBeInTheDocument();
    expect(screen.getByText(/cannot be opened safely/)).toBeInTheDocument();
  });

  it("shows an error and loads again on Retry", async () => {
    let calls = 0;
    await openDetails(() => {
      calls += 1;
      return calls === 1
        ? json({ detail: "Boom" }, 500)
        : json({ status: "ok", recipe: makeRecipe(), error: null });
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Spaghetti al Pomodoro" })).toBeVisible();
    expect(calls).toBe(2);
  });

  it("shows an error for an unexpected answer and for a missing item", async () => {
    await openDetails(() => json({ unexpected: true }));
    expect(await screen.findByText(/unexpected recipe/)).toBeInTheDocument();
  });

  it("shows the server's message when the item is not found", async () => {
    await openDetails(() => json({ detail: "Item not found." }, 404));
    expect(await screen.findByRole("alert")).toHaveTextContent("Item not found.");
  });

  it("goes back to the login when the server refuses the token", async () => {
    await openDetails(() => json({ detail: "Not authenticated" }, 401));
    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
    expect(localStorage.getItem("pocket.session")).toBeNull();
  });

  it("goes back to the same list page", async () => {
    storePocketSession();
    const offsets: string[] = [];
    installFetch({
      "GET /api/items": (url) => {
        offsets.push(new URL(url, "http://x").searchParams.get("offset") ?? "");
        return json({
          items: [makeItem({ id: "item-1", title: "Pasta" })],
          total: PAGE_SIZE + 5,
        });
      },
      "GET /api/items/item-1/recipe": () => json({ status: null, recipe: null, error: null }),
    });
    render(<App />);
    // Go to the second page, open an item, come back.
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));

    expect(await screen.findByRole("button", { name: "Details: Pasta" })).toBeInTheDocument();
    // The list was reloaded with the offset of page two, not page one.
    expect(offsets.at(-1)).toBe(String(PAGE_SIZE));
    expect(screen.queryByRole("button", { name: "Back to the list" })).not.toBeInTheDocument();
  });
});

describe("extraction state in the detail view (no badge since #50)", () => {
  it("shows the failure reason as plain text and no badge", async () => {
    await openDetails(
      () =>
        json({
          status: "failed",
          recipe: null,
          error: "No schema.org Recipe found in the page data. The LLM request failed.",
        }),
      { extractionStatus: "failed" },
    );
    expect(await screen.findByText(/No recipe data found on this page/)).toBeInTheDocument();
    expect(screen.getByText(/Reason: No schema.org Recipe found/)).toBeInTheDocument();
    expect(screen.queryByText("No recipe")).not.toBeInTheDocument();
    expect(document.querySelector(".status-badge")).toBeNull();
  });

  it("shows the plain message without a reason line when the API sends none", async () => {
    await openDetails(() => json({ status: "not_applicable", recipe: null, error: null }));
    expect(await screen.findByText(/No recipe data found on this page/)).toBeInTheDocument();
    expect(screen.queryByText(/Reason:/)).not.toBeInTheDocument();
  });

  it("shows no badge for a status that is not extracted yet", async () => {
    await openDetails(() => json({ status: null, recipe: null, error: null }));
    await screen.findByText(/No recipe data found on this page/);
    expect(screen.getByText(/has not been extracted yet/)).toBeInTheDocument();
    expect(screen.queryByText("Not extracted yet")).not.toBeInTheDocument();
  });

  it("explains a pending extraction in text and offers 'Check again'", async () => {
    await openDetails(() => json({ status: "pending", recipe: null, error: null }), {
      extractionStatus: "pending",
    });
    expect(await screen.findByText(/being extracted in the background/)).toBeInTheDocument();
    expect(screen.queryByText("Extracting…")).not.toBeInTheDocument();
    // A pending item gets no Try again button.
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("'Check again' reloads the recipe once the extraction is done", async () => {
    let answers = 0;
    await openDetails(
      () => {
        answers += 1;
        return answers === 1
          ? json({ status: "pending", recipe: null, error: null })
          : json({ status: "ok", recipe: makeRecipe(), error: null });
      },
      { extractionStatus: "pending" },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("heading", { name: "Spaghetti al Pomodoro" })).toBeVisible();
  });

  it("'Try again' queues a failed item and then shows the pending text", async () => {
    let queued = false;
    const fetchMock = installFetch({
      "GET /api/items": () => json({ items: [makeItem({ extractionStatus: "failed" })], total: 1 }),
      "GET /api/items/item-1/recipe": () =>
        queued
          ? json({ status: "pending", recipe: null, error: null })
          : json({ status: "failed", recipe: null, error: "No recipe." }),
      "POST /api/items/item-1/extract": () => {
        queued = true;
        return json(makeItem({ extractionStatus: "pending" }));
      },
    });
    storePocketSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByText(/being extracted in the background/)).toBeInTheDocument();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(headerOf(post?.[1], "Authorization")).toBe("Bearer pkt_stored");
  });

  it("shows an error if 'Try again' fails", async () => {
    installFetch({
      "GET /api/items": () => json({ items: [makeItem({ extractionStatus: "failed" })], total: 1 }),
      "GET /api/items/item-1/recipe": () =>
        json({ status: "failed", recipe: null, error: "No recipe." }),
      "POST /api/items/item-1/extract": () => json({ detail: "Item not found." }, 404),
    });
    storePocketSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Item not found.");
  });

  it("shows the recipe without any status badge, even an incomplete one", async () => {
    await openDetails(() =>
      json({
        status: "ok",
        recipe: makeRecipe({ steps: [], ingredients: ["salt"] }),
        error: null,
      }),
    );
    expect(await screen.findByRole("heading", { name: "Spaghetti al Pomodoro" })).toBeVisible();
    expect(screen.queryByText("Incomplete recipe")).not.toBeInTheDocument();
    expect(screen.queryByText("Complete")).not.toBeInTheDocument();
    expect(screen.queryByText("From page data")).not.toBeInTheDocument();
    expect(document.querySelector(".status-badge")).toBeNull();
  });

  it("shows no badge after a request error", async () => {
    await openDetails(() => json({ detail: "boom" }, 500));
    await screen.findByRole("alert");
    expect(document.querySelector(".status-badge")).toBeNull();
  });
});

describe("export actions in the detail view", () => {
  /** Edit is the main action (filled), Back is secondary (outlined). */
  it("uses the primary variant for Edit and the secondary one for Back", async () => {
    await openDetails(() => json({ status: "ok", recipe: makeRecipe(), error: null }));

    expect(await screen.findByRole("button", { name: "Edit" })).toHaveClass("btn-primary");
    expect(screen.getByRole("button", { name: "Back to the list" })).toHaveClass("btn-secondary");
  });

  /** The same buttons as in the list, now under the recipe. */
  it.each(["ok", "done"])("offers all three exports for a %s recipe", async (status) => {
    await openDetails(() => json({ status, recipe: makeRecipe(), error: null }));

    expect(await screen.findByRole("button", { name: "Mealie JSON" })).toBeVisible();
    expect(screen.getByRole("button", { name: "CSV" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Send to Mealie" })).toBeVisible();
  });

  /** No recipe means nothing to export (the backend would answer 409). */
  it.each([
    ["pending", null],
    ["failed", "No recipe."],
    ["not_applicable", null],
  ])("hides the exports for a %s item", async (status, error) => {
    await openDetails(() => json({ status, recipe: null, error }));

    // Wait until the recipe request is answered, then check that nothing is offered.
    await waitFor(() => expect(screen.queryByText("Loading the recipe…")).toBeNull());
    expect(screen.queryByRole("button", { name: "CSV" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send to Mealie" })).toBeNull();
  });

  /** Nor while loading or after a failed request. */
  it("hides the exports after a request error", async () => {
    await openDetails(() => json({ detail: "boom" }, 500));

    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Mealie JSON" })).toBeNull();
  });

  /** The download goes through the API helper and reports success. */
  it("downloads the CSV from the detail view", async () => {
    const savedNames = stubDownloads();
    const fetchMock = installFetch({
      "GET /api/items": () => json({ items: [makeItem()], total: 1 }),
      "GET /api/items/item-1/recipe": () =>
        json({ status: "ok", recipe: makeRecipe(), error: null }),
      "GET /api/items/item-1/export/csv": () => fileResponse("pasta.csv", "text/csv", "name\r\n"),
    });
    storePocketSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));

    fireEvent.click(await screen.findByRole("button", { name: "CSV" }));

    expect(await screen.findByRole("status")).toHaveTextContent("CSV downloaded.");
    expect(savedNames).toEqual(["pasta.csv"]);
    const call = fetchMock.mock.calls.find(([url]) => url === "/api/items/item-1/export/csv");
    expect(headerOf(call?.[1], "Authorization")).toBe("Bearer pkt_stored");
  });

  /** The push shows the slug, and a refusal shows the server's reason. */
  it("sends the recipe to Mealie and shows errors", async () => {
    let refuse = false;
    installFetch({
      "GET /api/items": () => json({ items: [makeItem()], total: 1 }),
      "GET /api/items/item-1/recipe": () =>
        json({ status: "ok", recipe: makeRecipe(), error: null }),
      "POST /api/items/item-1/export/mealie": () =>
        refuse ? json({ detail: "Mealie is not configured." }, 503) : json({ slug: "pasta" }),
    });
    storePocketSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));

    fireEvent.click(await screen.findByRole("button", { name: "Send to Mealie" }));
    expect(await screen.findByRole("status")).toHaveTextContent('Saved to Mealie as "pasta".');

    refuse = true;
    fireEvent.click(screen.getByRole("button", { name: "Send to Mealie" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Mealie is not configured.");
  });

  /** A 401 during an export ends the session like in the list. */
  it("returns to the login when the export is refused", async () => {
    installFetch({
      "GET /api/items": () => json({ items: [makeItem()], total: 1 }),
      "GET /api/items/item-1/recipe": () =>
        json({ status: "ok", recipe: makeRecipe(), error: null }),
      "GET /api/items/item-1/export/mealie": () => json({ detail: "Not authenticated" }, 401),
    });
    storePocketSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));

    fireEvent.click(await screen.findByRole("button", { name: "Mealie JSON" }));

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
  });
});
