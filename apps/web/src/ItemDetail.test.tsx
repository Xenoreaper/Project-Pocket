/**
 * Tests of the item detail view: metadata, recipe, missing or failed
 * extraction, unsafe URLs, error with retry, expired login and the way back
 * to the list. They run through `App` (like `App.test.tsx`) with a fake
 * `fetch`, so nothing touches the network.
 */
import type { Recipe } from "@project-pocket/shared/api";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { formatDuration, hasAmount, recipeProblems } from "./itemFormat";
import { PAGE_SIZE } from "./ItemList";
import { headerOf, installFetch, json, makeItem } from "./test-helpers";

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

describe("hasAmount", () => {
  it("accepts digits and unicode fractions", () => {
    expect(hasAmount("200 g spaghetti")).toBe(true);
    expect(hasAmount("½ cup sugar")).toBe(true);
    expect(hasAmount("salt, ¼ tsp")).toBe(true);
    expect(hasAmount("⅓ onion")).toBe(true);
  });

  it("rejects lines without a number", () => {
    expect(hasAmount("salt")).toBe(false);
    expect(hasAmount("a pinch of pepper")).toBe(false);
    expect(hasAmount("")).toBe(false);
  });
});

describe("recipeProblems", () => {
  it("is empty for a complete recipe", () => {
    expect(recipeProblems(makeRecipe())).toEqual([]);
  });

  it("lists every missing part", () => {
    expect(recipeProblems(makeRecipe({ steps: [] }))).toEqual(["No instructions"]);
    expect(recipeProblems(makeRecipe({ ingredients: [] }))).toEqual(["No ingredients"]);
    expect(recipeProblems(makeRecipe({ ingredients: ["2 eggs", "salt"] }))).toEqual([
      "Some ingredients have no amount",
    ]);
  });
});

describe("extraction status badge in the detail view", () => {
  it("shows a red 'No recipe' badge with the reason of a failed extraction", async () => {
    await openDetails(
      () =>
        json({
          status: "failed",
          recipe: null,
          error: "No schema.org Recipe found in the page data. The LLM request failed.",
        }),
      { extractionStatus: "failed" },
    );
    const badge = await screen.findByText("No recipe");
    expect(badge).toHaveClass("status-red");
    expect(screen.getByText(/The LLM request failed\./)).toBeInTheDocument();
  });

  it("shows 'No recipe' without a reason when the API sends none", async () => {
    await openDetails(() => json({ status: "not_applicable", recipe: null, error: null }));
    expect(await screen.findByText("No recipe")).toHaveClass("status-red");
  });

  it("shows a grey 'Not extracted yet' badge with a hint when the status is null", async () => {
    await openDetails(() => json({ status: null, recipe: null, error: null }));
    expect(await screen.findByText("Not extracted yet")).toHaveClass("status-grey");
    expect(screen.getByText(/and sync to extract it/)).toBeInTheDocument();
  });

  it("shows a blue 'Extracting…' badge while the server works on it", async () => {
    await openDetails(() => json({ status: "pending", recipe: null, error: null }), {
      extractionStatus: "pending",
    });
    expect(await screen.findByText("Extracting…")).toHaveClass("status-blue");
    expect(screen.getByText(/being extracted in the background/)).toBeInTheDocument();
    // A pending item is not "no recipe": no red badge and no Try again button.
    expect(screen.queryByText("No recipe")).not.toBeInTheDocument();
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

  it("'Try again' queues a failed item and shows it as extracting", async () => {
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

    expect(await screen.findByText("Extracting…")).toHaveClass("status-blue");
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

  it("shows a yellow 'Incomplete recipe' badge listing what is missing", async () => {
    await openDetails(() =>
      json({
        status: "ok",
        recipe: makeRecipe({ steps: [], ingredients: ["salt"] }),
        error: null,
      }),
    );
    expect(await screen.findByText("Incomplete recipe")).toHaveClass("status-yellow");
    expect(screen.getByText("No instructions")).toBeInTheDocument();
    expect(screen.getByText("Some ingredients have no amount")).toBeInTheDocument();
    expect(screen.queryByText("No ingredients")).not.toBeInTheDocument();
  });

  it("reports missing ingredients", async () => {
    await openDetails(() =>
      json({ status: "ok", recipe: makeRecipe({ ingredients: [] }), error: null }),
    );
    expect(await screen.findByText("No ingredients")).toBeInTheDocument();
  });

  it("shows a quiet 'Complete' badge and the script source label", async () => {
    await openDetails(() => json({ status: "ok", recipe: makeRecipe(), error: null }));
    expect(await screen.findByText("Complete")).toHaveClass("status-green");
    expect(screen.getByText("From page data")).toBeInTheDocument();
    expect(screen.queryByText("Incomplete recipe")).not.toBeInTheDocument();
  });

  it("labels a recipe from the LLM fallback as extracted by AI", async () => {
    await openDetails(() =>
      json({ status: "ok", recipe: makeRecipe({ source: "llm" }), error: null }),
    );
    expect(await screen.findByText("Extracted by AI")).toBeInTheDocument();
  });

  it("shows no badge while loading or after a request error", async () => {
    await openDetails(() => json({ detail: "boom" }, 500));
    await screen.findByRole("alert");
    expect(screen.queryByText("No recipe")).not.toBeInTheDocument();
    expect(screen.queryByText("Not extracted yet")).not.toBeInTheDocument();
  });
});

describe("extraction status badge in the list", () => {
  /** Render the list with one item of the given extraction status. */
  async function renderList(extractionStatus: string | null) {
    storePocketSession();
    installFetch({
      "GET /api/items": () => json({ items: [makeItem({ extractionStatus })], total: 1 }),
    });
    render(<App />);
    await screen.findByRole("button", { name: "Details: Pasta" });
  }

  it("shows a red 'No recipe' badge for a failed extraction", async () => {
    await renderList("failed");
    expect(screen.getByText("No recipe")).toHaveClass("status-red");
  });

  it("shows a grey 'Not extracted yet' badge for status null", async () => {
    await renderList(null);
    expect(screen.getByText("Not extracted yet")).toHaveClass("status-grey");
  });

  it("shows a blue 'Extracting…' badge for a pending extraction", async () => {
    await renderList("pending");
    expect(screen.getByText("Extracting…")).toHaveClass("status-blue");
  });

  it("shows no badge for ok", async () => {
    await renderList("ok");
    expect(screen.queryByText("No recipe")).not.toBeInTheDocument();
    expect(screen.queryByText("Not extracted yet")).not.toBeInTheDocument();
  });

  it("shows no badge for not_applicable", async () => {
    await renderList("not_applicable");
    expect(screen.queryByText("No recipe")).not.toBeInTheDocument();
    expect(screen.queryByText("Not extracted yet")).not.toBeInTheDocument();
  });
});
