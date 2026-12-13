/**
 * Helpers shared by the web app's tests (not part of the app itself).
 *
 * `installFetch` replaces the global `fetch` with a fake that answers from a
 * table of routes, so no test touches the network (AGENTS.md §6).
 */
import type { SyncedItem } from "@project-pocket/shared/api";
import { vi } from "vitest";

/** Answers one request. */
export type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

/** Build a JSON response. */
export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Install a fake `fetch`.
 *
 * @param routes handlers keyed by `"METHOD /path"`; the query string is ignored
 *   when matching, but handlers get the full URL
 * @returns the mock, so tests can inspect `mock.calls`
 */
export function installFetch(routes: Record<string, Handler>) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const handler = routes[`${method} ${url.split("?")[0]}`];
    if (!handler) {
      // A request the test did not expect: fail loudly instead of hanging.
      throw new Error(`Unexpected request: ${method} ${url}`);
    }
    return handler(url, init);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** A synced item with sensible defaults; override what a test cares about. */
export function makeItem(overrides: Partial<SyncedItem> = {}): SyncedItem {
  return {
    id: "item-1",
    url: "https://example.org/pasta",
    title: "Pasta",
    favicon: null,
    description: null,
    siteName: "Example Kitchen",
    canonicalUrl: null,
    lang: null,
    category: "recipes",
    categoryLabel: "Recipes",
    tags: ["dinner", "quick"],
    note: "",
    savedAt: "2026-11-20T10:00:00Z",
    updatedAt: "2026-11-20T10:00:00Z",
    syncedAt: "2026-11-21T10:00:00Z",
    // Set by the recipe extraction (#29); null means "not extracted yet".
    extractionStatus: null,
    recipeSource: null,
    recipeProblems: [],
    extractionError: null,
    ...overrides,
  };
}

/** Header value of the request that was sent, e.g. `Authorization`. */
export function headerOf(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

/**
 * Replace the browser APIs that a download needs.
 *
 * jsdom has no object URLs and does not navigate on a link click, so tests
 * capture the suggested file names instead of saving anything.
 *
 * @returns the list the file names are pushed to
 */
export function stubDownloads(): string[] {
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
export function fileResponse(filename: string, type: string, body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
