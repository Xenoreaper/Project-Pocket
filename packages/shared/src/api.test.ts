/**
 * Tests for the API contract helpers.
 *
 * The example responses are copied from the JSON the backend really returns
 * (see `backend/tests/test_items.py`), so a test breaks if the shapes drift.
 */
import { describe, expect, it } from "vitest";
import {
  apiErrorMessage,
  csvExportRoute,
  isAuthConfig,
  isItemFacets,
  isItemListResponse,
  extractRoute,
  shoppingListRoute,
  isMealiePushResponse,
  isShoppingListResponse,
  itemRoute,
  isRecipeResponse,
  mealieExportRoute,
  recipeRoute,
  isLoginResponse,
  isSyncedItem,
  toSyncPayload,
  type SyncedItem,
} from "./api";
import type { SavedPage } from "./index";

/** A complete page with all optional fields, as stored by the extension. */
function makeSavedPage(overrides: Partial<SavedPage> = {}): SavedPage {
  return {
    id: "local-id",
    url: "https://example.com/soup",
    title: "Soup",
    favicon: "https://example.com/favicon.ico",
    description: "A soup",
    siteName: "Example",
    canonicalUrl: "https://example.com/soup",
    lang: "en",
    category: "recipes",
    tags: ["quick"],
    note: "Try this",
    savedAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-02T10:00:00.000Z",
    snapshot: {
      jsonLd: [{ "@type": "Recipe" }],
      text: "Boil water.",
      capturedAt: "2026-11-01T10:00:00.000Z",
      truncated: false,
    },
    sync: { status: "pending" },
    ...overrides,
  };
}

/** An item exactly as `GET /api/items` returns it. */
function makeSyncedItem(overrides: Partial<SyncedItem> = {}): SyncedItem {
  return {
    id: "e7d644a4-c465-4dad-9d30-be5c68b80156",
    url: "https://example.com/soup",
    title: "Soup",
    favicon: null,
    description: null,
    siteName: null,
    canonicalUrl: null,
    lang: null,
    category: "recipes",
    categoryLabel: "Recipes",
    tags: [],
    note: "",
    savedAt: "2026-11-11T10:00:00Z",
    updatedAt: "2026-11-11T10:00:00Z",
    syncedAt: "2026-11-11T15:21:22.226698Z",
    extractionStatus: "ok",
    recipeSource: "script",
    recipeProblems: [],
    extractionError: null,
    ...overrides,
  };
}

describe("toSyncPayload", () => {
  it("copies the page and adds the category label", () => {
    const payload = toSyncPayload(makeSavedPage(), "Recipes");

    expect(payload.categoryLabel).toBe("Recipes");
    expect(payload.siteName).toBe("Example");
    expect(payload.updatedAt).toBe("2026-11-02T10:00:00.000Z");
  });

  it("leaves out the fields that only exist locally", () => {
    const payload = toSyncPayload(makeSavedPage(), "Recipes");

    expect(payload).not.toHaveProperty("id");
    expect(payload).not.toHaveProperty("sync");
  });

  it("omits missing optional fields instead of sending undefined", () => {
    const { favicon: _favicon, lang: _lang, ...withoutOptional } = makeSavedPage();

    const payload = toSyncPayload(withoutOptional, "Recipes");

    expect(Object.keys(payload)).not.toContain("favicon");
    expect(Object.keys(payload)).not.toContain("lang");
  });
});

describe("isSyncedItem / isItemListResponse", () => {
  it("accepts a real server response", () => {
    expect(isItemListResponse({ items: [makeSyncedItem()], total: 1 })).toBe(true);
  });

  it("accepts strings in the optional fields", () => {
    expect(isSyncedItem(makeSyncedItem({ siteName: "Example" }))).toBe(true);
  });

  it("rejects an unknown category", () => {
    expect(isSyncedItem({ ...makeSyncedItem(), category: "unknown" })).toBe(false);
  });

  it("rejects bad values in the list summary fields", () => {
    expect(isSyncedItem({ ...makeSyncedItem(), recipeSource: "magic" })).toBe(false);
    expect(isSyncedItem({ ...makeSyncedItem(), recipeProblems: [1] })).toBe(false);
    expect(isSyncedItem({ ...makeSyncedItem(), extractionError: 5 })).toBe(false);
  });

  it("accepts a failed item with its reason and every source", () => {
    const failed = makeSyncedItem({
      extractionStatus: "failed",
      recipeSource: null,
      extractionError: "No recipe found.",
    });

    expect(isSyncedItem(failed)).toBe(true);
    for (const source of ["script", "llm", "manual"] as const) {
      expect(isSyncedItem(makeSyncedItem({ recipeSource: source }))).toBe(true);
    }
  });

  it("accepts an item from a server without the recipe summary fields", () => {
    const { recipeSource, recipeProblems, extractionError, ...old } = makeSyncedItem();
    void recipeSource;
    void recipeProblems;
    void extractionError;

    expect(isSyncedItem(old)).toBe(true);
    expect(isItemListResponse({ items: [old], total: 1 })).toBe(true);
  });

  it("rejects a list containing one broken item", () => {
    const broken = { ...makeSyncedItem(), tags: "quick" };

    expect(isItemListResponse({ items: [makeSyncedItem(), broken], total: 2 })).toBe(false);
  });

  it("rejects a missing total", () => {
    expect(isItemListResponse({ items: [] })).toBe(false);
  });
});

describe("isRecipeResponse / recipeRoute", () => {
  const recipe = {
    name: "Soup",
    description: null,
    image: null,
    ingredients: ["water"],
    steps: [{ text: "Boil.", section: null }],
    recipeYield: "4",
    prepTime: null,
    cookTime: "PT10M",
    totalTime: null,
    source: "script",
  };

  it("accepts an ok, a failed and a not-extracted response", () => {
    expect(isRecipeResponse({ status: "ok", recipe, error: null })).toBe(true);
    expect(isRecipeResponse({ status: "failed", recipe: null, error: "No Recipe." })).toBe(true);
    expect(isRecipeResponse({ status: null, recipe: null, error: null })).toBe(true);
  });

  it("accepts a pending response (extraction still running)", () => {
    expect(isRecipeResponse({ status: "pending", recipe: null, error: null })).toBe(true);
  });

  it("accepts a done response with a manual recipe", () => {
    const manual = { ...recipe, source: "manual" };

    expect(isRecipeResponse({ status: "done", recipe: manual, error: null })).toBe(true);
  });

  it("rejects an unknown recipe source", () => {
    const odd = { ...recipe, source: "magic" };

    expect(isRecipeResponse({ status: "ok", recipe: odd, error: null })).toBe(false);
  });

  it("rejects a recipe with a broken step", () => {
    const broken = { ...recipe, steps: [{ section: null }] };

    expect(isRecipeResponse({ status: "ok", recipe: broken, error: null })).toBe(false);
  });

  it("fills the item ID into the route", () => {
    expect(recipeRoute("a b")).toBe("/api/items/a%20b/recipe");
    expect(extractRoute("a b")).toBe("/api/items/a%20b/extract");
    expect(itemRoute("a b")).toBe("/api/items/a%20b");
    expect(mealieExportRoute("a b")).toBe("/api/items/a%20b/export/mealie");
    expect(csvExportRoute("a b")).toBe("/api/items/a%20b/export/csv");
    expect(shoppingListRoute()).toBe("/api/shopping-list");
    expect(shoppingListRoute("markdown")).toBe("/api/shopping-list?format=markdown");
  });

  it("adds discard_edit only when the user confirmed it", () => {
    expect(extractRoute("x", true)).toBe("/api/items/x/extract?discard_edit=true");
    expect(extractRoute("x", false)).toBe("/api/items/x/extract");
  });
});

describe("isMealiePushResponse", () => {
  it("accepts a slug and rejects an empty or missing one", () => {
    expect(isMealiePushResponse({ slug: "tomato-soup" })).toBe(true);
    expect(isMealiePushResponse({ slug: "" })).toBe(false);
    expect(isMealiePushResponse({ slug: 42 })).toBe(false);
    expect(isMealiePushResponse(null)).toBe(false);
  });
});

describe("isShoppingListResponse", () => {
  const valid = {
    lines: [
      {
        amount: "650",
        unit: "g",
        name: "Mehl",
        text: "650 g Mehl",
        sources: ["Pasta", "Brot"],
        group: "Mehl",
      },
      {
        amount: null,
        unit: null,
        name: "Salz",
        text: "Salz",
        sources: ["Pasta"],
        group: "Salz",
      },
    ],
    recipes: ["Pasta", "Brot"],
    skipped: [{ itemId: "x", reason: "not_found" }],
  };

  it("accepts a list with amounts, text lines and skipped items", () => {
    expect(isShoppingListResponse(valid)).toBe(true);
    expect(isShoppingListResponse({ lines: [], recipes: [], skipped: [] })).toBe(true);
  });

  it("rejects wrong shapes", () => {
    expect(isShoppingListResponse(null)).toBe(false);
    expect(isShoppingListResponse({ ...valid, lines: "no" })).toBe(false);
    expect(isShoppingListResponse({ ...valid, recipes: [1] })).toBe(false);
    expect(isShoppingListResponse({ ...valid, skipped: [{ itemId: "x", reason: "other" }] })).toBe(
      false,
    );
    expect(isShoppingListResponse({ ...valid, lines: [{ ...valid.lines[0], amount: 650 }] })).toBe(
      false,
    );
    expect(isShoppingListResponse({ ...valid, lines: [{ ...valid.lines[0], sources: [1] }] })).toBe(
      false,
    );
    // The group name must be text (a line without one is not a valid answer of this server).
    expect(isShoppingListResponse({ ...valid, lines: [{ ...valid.lines[0], group: 3 }] })).toBe(
      false,
    );
    expect(
      isShoppingListResponse({
        ...valid,
        lines: [{ amount: null, unit: null, name: "Salz", text: "Salz", sources: [] }],
      }),
    ).toBe(false);
  });
});

describe("isAuthConfig / isLoginResponse", () => {
  it("accepts a server without Keycloak", () => {
    expect(isAuthConfig({ provider: "local", registrationEnabled: true, oidc: null })).toBe(true);
  });

  it("accepts a server with Keycloak", () => {
    const config = {
      provider: "keycloak",
      registrationEnabled: false,
      oidc: { issuer: "http://localhost:8080/realms/pocket", clientId: "project-pocket" },
    };

    expect(isAuthConfig(config)).toBe(true);
  });

  it("rejects an incomplete Keycloak block", () => {
    const config = { provider: "keycloak", registrationEnabled: true, oidc: { issuer: "x" } };

    expect(isAuthConfig(config)).toBe(false);
  });

  it("accepts a server with LDAP", () => {
    expect(isAuthConfig({ provider: "ldap", registrationEnabled: false, oidc: null })).toBe(true);
  });

  it("rejects an unknown or missing provider", () => {
    expect(isAuthConfig({ provider: "saml", registrationEnabled: true, oidc: null })).toBe(false);
    expect(isAuthConfig({ registrationEnabled: true, oidc: null })).toBe(false);
  });

  it("rejects values that are not objects", () => {
    expect(isAuthConfig(null)).toBe(false);
    expect(isAuthConfig("ldap")).toBe(false);
  });

  it("accepts a login response and rejects one without user", () => {
    const login = {
      token: "pkt_abc",
      expiresAt: "2026-12-11T10:00:00Z",
      user: { id: "u1", displayName: "anna" },
    };

    expect(isLoginResponse(login)).toBe(true);
    expect(isLoginResponse({ ...login, user: null })).toBe(false);
  });
});

describe("apiErrorMessage", () => {
  it("uses the backend's own message", () => {
    expect(apiErrorMessage(409, { detail: "This username is taken." })).toBe(
      "This username is taken.",
    );
  });

  it("summarises a validation error", () => {
    const body = { detail: [{ msg: "String should have at least 8 characters" }] };

    expect(apiErrorMessage(422, body)).toBe(
      "Invalid input: String should have at least 8 characters",
    );
  });

  it("names the field of a validation error", () => {
    const body = { detail: [{ loc: ["body", "recipeYield"], msg: "Input should be a string" }] };

    expect(apiErrorMessage(422, body)).toBe("Invalid input: recipeYield: Input should be a string");
  });

  it("falls back to the status code", () => {
    expect(apiErrorMessage(502, undefined)).toBe("The server answered with HTTP 502.");
  });
});

describe("isItemFacets", () => {
  it("accepts categories and tags, rejects other shapes", () => {
    const facets = { categories: [{ id: "recipes", label: "Recipes" }], tags: ["dinner"] };
    expect(isItemFacets(facets)).toBe(true);
    expect(isItemFacets({ categories: [], tags: [] })).toBe(true);
    expect(isItemFacets({ categories: [{ id: "recipes" }], tags: [] })).toBe(false);
    expect(isItemFacets({ categories: [], tags: [1] })).toBe(false);
    expect(isItemFacets(null)).toBe(false);
  });
});
