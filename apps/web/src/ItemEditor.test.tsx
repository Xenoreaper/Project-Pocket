/**
 * Tests of editing in the detail view (issue #10): the form, saving recipe, tags and
 * note, validation errors, creating a recipe by hand, the "done" state and the
 * confirmation before an edited recipe is extracted again. They run through `App`
 * with a fake `fetch`, like `ItemDetail.test.tsx`.
 */
import type { Recipe } from "@project-pocket/shared/api";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { isoToMinutes, minutesToIso, stepsToText, textToSteps } from "./itemFormat";
import { installFetch, json, makeItem } from "./test-helpers";

/** A recipe as the server returns it; tests override single fields. */
function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    name: "Spaghetti al Pomodoro",
    description: "A quick tomato pasta.",
    image: null,
    ingredients: ["200 g spaghetti", "1 can tomatoes"],
    steps: [
      { text: "Boil the pasta.", section: null },
      { text: "Simmer.", section: "Sauce" },
    ],
    recipeYield: "2 servings",
    prepTime: "PT10M",
    cookTime: "PT1H30M",
    totalTime: null,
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

/** The JSON body of the first request with this method. */
function bodyOf(mock: ReturnType<typeof installFetch>, method: string): Record<string, unknown> {
  const call = mock.mock.calls.find(([, init]) => init?.method === method);
  return JSON.parse(String(call?.[1]?.body)) as Record<string, unknown>;
}

/**
 * Open the details of one item with the given server state. `recipeAnswers` are used
 * in order for `GET .../recipe` (the last one repeats), so a reload after saving can
 * answer differently.
 */
async function openDetails(
  recipeAnswers: unknown[],
  extraRoutes: Parameters<typeof installFetch>[0] = {},
  itemOverrides = {},
) {
  storePocketSession();
  let reads = 0;
  const mock = installFetch({
    "GET /api/items": () => json({ items: [makeItem(itemOverrides)], total: 1 }),
    "GET /api/items/item-1/recipe": () =>
      json(recipeAnswers[Math.min(reads++, recipeAnswers.length - 1)]),
    ...extraRoutes,
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));
  return mock;
}

/** Change the value of a labelled field. */
function type(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("edit helpers", () => {
  it("converts ISO durations to minutes and back", () => {
    expect(isoToMinutes("PT1H30M")).toBe("90");
    expect(isoToMinutes("P1DT1H")).toBe("1500");
    expect(isoToMinutes("PT90S")).toBe("2");
    expect(isoToMinutes(null)).toBe("");
    expect(isoToMinutes("soon")).toBe("");
    expect(minutesToIso("90")).toBe("PT1H30M");
    expect(minutesToIso("120")).toBe("PT2H");
    expect(minutesToIso("5")).toBe("PT5M");
  });

  it("treats an empty or zero time as none and a bad one as invalid", () => {
    expect(minutesToIso("")).toBeNull();
    expect(minutesToIso("0")).toBeNull();
    expect(minutesToIso("1.5")).toBeUndefined();
    expect(minutesToIso("-3")).toBeUndefined();
    expect(minutesToIso("abc")).toBeUndefined();
  });

  it("turns steps into text and back, keeping the sections", () => {
    const steps = [
      { text: "Boil.", section: null },
      { text: "Chop.", section: "Sauce" },
      { text: "Simmer.", section: "Sauce" },
    ];
    expect(stepsToText(steps)).toBe("Boil.\n# Sauce\nChop.\nSimmer.");
    expect(textToSteps(stepsToText(steps))).toEqual(steps);
    expect(textToSteps("\n  one \n\n# \ntwo")).toEqual([
      { text: "one", section: null },
      { text: "two", section: null },
    ]);
  });
});

describe("editing in the detail view", () => {
  it("opens a form filled with the recipe, tags and note, and Cancel sends nothing", async () => {
    const mock = await openDetails(
      [{ status: "ok", recipe: makeRecipe(), error: null }],
      {},
      { note: "Use less salt" },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));

    expect(screen.getByLabelText("Recipe name")).toHaveValue("Spaghetti al Pomodoro");
    expect(screen.getByLabelText(/^Ingredients/)).toHaveValue("200 g spaghetti\n1 can tomatoes");
    expect(screen.getByLabelText(/^Steps/)).toHaveValue("Boil the pasta.\n# Sauce\nSimmer.");
    expect(screen.getByLabelText("Cook time (minutes)")).toHaveValue(90);
    expect(screen.getByLabelText(/^Tags/)).toHaveValue("dinner, quick");
    expect(screen.getByLabelText("Note")).toHaveValue("Use less salt");

    type("Recipe name", "Changed");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText("Recipe name")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Spaghetti al Pomodoro" })).toBeInTheDocument();
    expect(mock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("saves the recipe, tags and note and then shows the edited recipe", async () => {
    const saved = makeRecipe({ name: "My Pasta", source: "manual" });
    const mock = await openDetails(
      [
        { status: "ok", recipe: makeRecipe(), error: null },
        { status: "done", recipe: saved, error: null },
      ],
      {
        "PUT /api/items/item-1/recipe": () => json({ status: "done", recipe: saved, error: null }),
        "PATCH /api/items/item-1": () =>
          json(makeItem({ tags: ["dinner", "new"], note: "Better", extractionStatus: "done" })),
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    type("Recipe name", " My Pasta ");
    type(/^Ingredients/, "200 g spaghetti\n\n2 tomatoes\n");
    type("Prep time (minutes)", "15");
    type(/^Tags/, "dinner, new,");
    type("Note", "Better");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    // The edited recipe shows (the badge itself lives in the list).
    expect(await screen.findByRole("heading", { name: "My Pasta", level: 3 })).toBeInTheDocument();
    // The new tags and note show at once, and the form is closed.
    expect(screen.getByText("Better")).toBeInTheDocument();
    expect(screen.getByText("new")).toBeInTheDocument();
    expect(screen.queryByLabelText("Recipe name")).not.toBeInTheDocument();

    expect(bodyOf(mock, "PUT")).toMatchObject({
      name: "My Pasta",
      ingredients: ["200 g spaghetti", "2 tomatoes"],
      steps: [
        { text: "Boil the pasta.", section: null },
        { text: "Simmer.", section: "Sauce" },
      ],
      prepTime: "PT15M",
      cookTime: "PT1H30M",
      totalTime: null,
      image: null,
    });
    expect(bodyOf(mock, "PATCH")).toEqual({ tags: ["dinner", "new"], note: "Better" });
  });

  it("does not send tags and note when only the recipe changed", async () => {
    const saved = makeRecipe({ source: "manual" });
    const mock = await openDetails(
      [
        { status: "ok", recipe: makeRecipe(), error: null },
        { status: "done", recipe: saved, error: null },
      ],
      {
        "PUT /api/items/item-1/recipe": () => json({ status: "done", recipe: saved, error: null }),
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByRole("button", { name: "Extract again from the page" }),
    ).toBeInTheDocument();
    expect(mock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  it("shows the server's validation message and keeps the form open", async () => {
    await openDetails([{ status: "ok", recipe: makeRecipe(), error: null }], {
      "PUT /api/items/item-1/recipe": () =>
        json({ detail: "Prep time must be an ISO 8601 duration such as PT1H30M." }, 422),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Prep time must be an ISO 8601");
    // Still editing, nothing marked as confirmed.
    expect(screen.getByLabelText("Recipe name")).toBeInTheDocument();
    expect(screen.queryByText("Confirmed")).not.toBeInTheDocument();
  });

  it("names the field when the server sends a list of problems", async () => {
    await openDetails([{ status: "ok", recipe: makeRecipe(), error: null }], {
      "PUT /api/items/item-1/recipe": () =>
        json(
          { detail: [{ loc: ["body", "recipeYield"], msg: "Input should be a valid string" }] },
          422,
        ),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid input: recipeYield: Input should be a valid string",
    );
  });

  it("rejects an empty name and a bad time before sending anything", async () => {
    const mock = await openDetails([{ status: "ok", recipe: makeRecipe(), error: null }]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));

    type("Recipe name", "  ");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("needs a name");

    type("Recipe name", "Pasta");
    type("Total time (minutes)", "1.5");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("whole numbers of minutes");

    expect(mock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("lets the user write a recipe by hand for a failed page", async () => {
    const written = makeRecipe({
      name: "Pasta",
      ingredients: ["pasta"],
      steps: [{ text: "Cook.", section: null }],
      source: "manual",
    });
    const mock = await openDetails(
      [
        { status: "failed", recipe: null, error: "No recipe." },
        { status: "done", recipe: written, error: null },
      ],
      {
        "PUT /api/items/item-1/recipe": () =>
          json({ status: "done", recipe: written, error: null }),
      },
      { extractionStatus: "failed" },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    // The name starts as the page title; the lists start empty.
    expect(screen.getByLabelText("Recipe name")).toHaveValue("Pasta");
    expect(screen.getByLabelText(/^Ingredients/)).toHaveValue("");
    type(/^Ingredients/, "pasta");
    type(/^Steps/, "Cook.");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("heading", { name: "Pasta", level: 3 })).toBeInTheDocument();
    expect(bodyOf(mock, "PUT")).toMatchObject({ name: "Pasta", ingredients: ["pasta"] });
  });

  it("edits only tags and note of a failed page when no recipe content was typed", async () => {
    const mock = await openDetails(
      [{ status: "failed", recipe: null, error: "No recipe." }],
      {
        "PATCH /api/items/item-1": () =>
          json(makeItem({ tags: ["x"], extractionStatus: "failed" })),
      },
      { extractionStatus: "failed" },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    type(/^Tags/, "x");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByLabelText("Recipe name")).not.toBeInTheDocument());
    expect(mock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    expect(bodyOf(mock, "PATCH")).toMatchObject({ tags: ["x"] });
  });

  it("goes back to the login when the token is refused while saving", async () => {
    await openDetails([{ status: "ok", recipe: makeRecipe(), error: null }], {
      "PUT /api/items/item-1/recipe": () => json({ detail: "Not authenticated" }, 401),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
  });
});

describe("a confirmed (done) recipe", () => {
  const done = { status: "done", recipe: makeRecipe({ source: "manual" }), error: null };

  it("shows the recipe and offers re-extraction, but no badge (it lives in the list)", async () => {
    await openDetails([done]);
    expect(
      await screen.findByRole("button", { name: "Extract again from the page" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Confirmed")).not.toBeInTheDocument();
    expect(screen.queryByText("Edited by you")).not.toBeInTheDocument();
  });

  it("asks before extracting again, and 'Keep my edit' sends nothing", async () => {
    const mock = await openDetails([done]);
    fireEvent.click(await screen.findByRole("button", { name: "Extract again from the page" }));

    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Your changes to the recipe are lost",
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep my edit" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("sends discard_edit=true only after the user confirms", async () => {
    let queued = false;
    const mock = installFetch({
      "GET /api/items": () => json({ items: [makeItem({ extractionStatus: "done" })], total: 1 }),
      "GET /api/items/item-1/recipe": () =>
        json(queued ? { status: "pending", recipe: null, error: null } : done),
      "POST /api/items/item-1/extract": () => {
        queued = true;
        return json(makeItem({ extractionStatus: "pending" }));
      },
    });
    storePocketSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));
    fireEvent.click(await screen.findByRole("button", { name: "Extract again from the page" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, discard my edit" }));

    expect(await screen.findByText(/being extracted in the background/)).toBeInTheDocument();
    const post = mock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(String(post?.[0])).toBe("/api/items/item-1/extract?discard_edit=true");
  });

  it("does not offer 'Extract again' for a recipe the server extracted", async () => {
    await openDetails([{ status: "ok", recipe: makeRecipe(), error: null }]);
    await screen.findByRole("heading", { name: "Spaghetti al Pomodoro" });
    expect(
      screen.queryByRole("button", { name: "Extract again from the page" }),
    ).not.toBeInTheDocument();
  });

  it("shows the server's 409 message if 'Try again' hits an edited recipe", async () => {
    installFetch({
      "GET /api/items": () => json({ items: [makeItem({ extractionStatus: "failed" })], total: 1 }),
      "GET /api/items/item-1/recipe": () =>
        json({ status: "failed", recipe: null, error: "No recipe." }),
      "POST /api/items/item-1/extract": () =>
        json({ detail: "This recipe was edited by you. Confirm to discard." }, 409),
    });
    storePocketSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("edited by you");
  });
});

describe("a save that fails halfway", () => {
  it("says the recipe was saved when only the tags and note failed", async () => {
    const saved = makeRecipe({ source: "manual" });
    await openDetails(
      [
        { status: "ok", recipe: makeRecipe(), error: null },
        { status: "done", recipe: saved, error: null },
      ],
      {
        "PUT /api/items/item-1/recipe": () => json({ status: "done", recipe: saved, error: null }),
        "PATCH /api/items/item-1": () => json({ detail: "Boom" }, 500),
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    type(/^Tags/, "changed");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The recipe was saved, but tags and note were not: Boom",
    );
    // The form stays open for a retry, and the page behind it already shows the new state.
    expect(screen.getByLabelText("Recipe name")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Extract again from the page" }),
    ).toBeInTheDocument();
  });
});
