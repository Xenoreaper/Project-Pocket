/**
 * Helpers shared by the end-to-end specs: creating accounts, seeding items
 * through the real REST API, waiting for the background extraction, and logging
 * in through the real login form.
 *
 * Seeding goes through the API on purpose: the browser extension (the real
 * source of items) cannot be driven by Playwright, but it sends exactly this
 * request (`POST /api/items`, see `SyncItemPayload` in packages/shared/src/api.ts).
 * The UI then shows what the backend really stored and extracted.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";
// Type-only imports are erased at run time, so no TypeScript from the shared
// package has to be loaded by Playwright.
import type { SyncedItem, SyncItemPayload } from "@project-pocket/shared/api";

/** A freshly registered account. */
export interface TestUser {
  username: string;
  password: string;
  /** Bearer token of a login made through the API (for seeding and polling). */
  token: string;
}

/** The recipe the seeded JSON-LD describes; tests compare the UI against it. */
export const TOMATO_SOUP = {
  name: "Tomato Soup",
  ingredient: "1 kg tomatoes",
  step: "Fry the onion.",
};

/** Header that authenticates an API call as a user. */
function auth(user: TestUser): Record<string, string> {
  return { Authorization: `Bearer ${user.token}` };
}

/**
 * Register a new local account through the API and log it in.
 *
 * The username is random, so every test (and every run against the same
 * database) gets its own empty pocket. The web app has no sign-up form yet, so the
 * API is the way to create an account.
 *
 * @param request Playwright's HTTP client, already pointed at the stack
 * @returns the credentials plus an API token
 */
export async function createUser(request: APIRequestContext): Promise<TestUser> {
  // 3-64 characters from [A-Za-z0-9._-] are allowed; a UUID without dashes fits.
  const username = `e2e-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const password = "e2e-test-password";
  const registered = await request.post("/api/auth/register", { data: { username, password } });
  expect(registered.status(), "registration").toBe(201);
  const login = await request.post("/api/auth/login", { data: { username, password } });
  expect(login.ok(), "API login").toBe(true);
  const body = (await login.json()) as { token: string };
  return { username, password, token: body.token };
}

/** A schema.org/Recipe block like the ones recipe sites put into their pages. */
export function recipeJsonLd(name: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name,
    description: "A simple soup and a classic.",
    recipeYield: "4 servings",
    prepTime: "PT10M",
    cookTime: "PT1H",
    recipeIngredient: [TOMATO_SOUP.ingredient, "1 onion, chopped", "500 ml vegetable stock"],
    recipeInstructions: [
      { "@type": "HowToStep", text: TOMATO_SOUP.step },
      { "@type": "HowToStep", text: "Add tomatoes and stock; simmer for 45 minutes." },
    ],
  };
}

/** What a test may choose when it seeds a page; everything else gets a default. */
export interface SeedOptions {
  title: string;
  category?: "recipes" | "diy";
  tags?: string[];
  /** JSON-LD blocks of the page snapshot; none means "a page without recipe data". */
  jsonLd?: unknown[];
}

/**
 * Upload one page like the extension does (`POST /api/items`).
 *
 * @returns the item as the server stored it (extraction is still queued)
 */
export async function seedItem(
  request: APIRequestContext,
  user: TestUser,
  options: SeedOptions,
): Promise<SyncedItem> {
  const category = options.category ?? "recipes";
  const now = new Date().toISOString();
  const payload: SyncItemPayload = {
    // A random URL: the server treats the URL as the identity of a page.
    url: `https://example.org/${crypto.randomUUID()}`,
    title: options.title,
    category,
    categoryLabel: category === "recipes" ? "Recipes" : "DIY Projects",
    tags: options.tags ?? [],
    note: "",
    snapshot: {
      jsonLd: options.jsonLd ?? [],
      text: "Some page text.",
      capturedAt: now,
      truncated: false,
    },
    savedAt: now,
    updatedAt: now,
  };
  const response = await request.post("/api/items", { data: payload, headers: auth(user) });
  expect(response.ok(), "POST /api/items").toBe(true);
  return (await response.json()) as SyncedItem;
}

/**
 * Wait until the background worker has finished an item ("pending" is over).
 *
 * `expect.poll` repeats the request until the value matches or the timeout
 * ends, which is how a test waits for something that happens on the server.
 *
 * @returns the final extraction status ("ok", "failed", "not_applicable", ...)
 */
export async function waitForExtraction(
  request: APIRequestContext,
  user: TestUser,
  item: SyncedItem,
): Promise<string | null> {
  let status: string | null = "pending";
  await expect
    .poll(
      async () => {
        const response = await request.get(`/api/items/${item.id}/recipe`, {
          headers: auth(user),
        });
        status = ((await response.json()) as { status: string | null }).status;
        return status;
      },
      { message: `extraction of "${item.title}"`, timeout: 30_000 },
    )
    .not.toBe("pending");
  return status;
}

/** Log in through the real form and wait for the list view. */
export async function loginViaUi(page: Page, user: TestUser): Promise<void> {
  await page.goto("/");
  // Wait until the start-up requests (auth config, service worker) are done. In CI,
  // Firefox sometimes sent no login request at all: the form was filled and clicked
  // while the app was still starting, and the typed values were lost (seen on PR #56).
  await page.waitForLoadState("networkidle");
  // `toPass` repeats the block until it succeeds or the time is up. One round fills
  // the form, clicks and waits at most 10 s for the login request; if a start-up
  // re-render swallowed the click, the next round simply tries again.
  await expect(async () => {
    await page.getByLabel("Username").fill(user.username);
    await page.getByLabel("Password").fill(user.password);
    // Start listening for the login request before the click that sends it. Waiting
    // for it makes a failure precise: "no request was sent" or "the server said 4xx"
    // instead of only "the heading never appeared".
    const loginResponse = page.waitForResponse(
      (response) => response.url().endsWith("/api/auth/login"),
      { timeout: 10_000 },
    );
    // `exact` keeps this from also matching a "Log in with Keycloak" button.
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    expect((await loginResponse).status(), "status of POST /api/auth/login").toBe(200);
  }).toPass({ timeout: 40_000 });
  await expect(page.getByRole("heading", { name: "Your pocket" })).toBeVisible();
}

/** The card of one item in the list, found by its title. */
export function itemCard(page: Page, title: string) {
  return page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: title }) });
}
