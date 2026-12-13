/**
 * Tests for the sync of saved pages.
 *
 * Pages and the connection live in WXT's in-memory fake browser; a fake
 * `fetch` plays the Pocket server and answers like the real `POST /api/items`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { CONNECTION_KEY, getConnection, type ServerConnection } from "./connection";
import { getPage, getPages, savePage, updatePage, type SavePageInput } from "./storage";
import {
  describeSync,
  isSyncRequest,
  runSync,
  syncPages,
  type SyncDeps,
  type SyncSummary,
} from "./sync";

const SERVER = "https://pocket.example.org";
const NOW = Date.parse("2026-11-27T10:00:00Z");

/** Build a fetch Response with a JSON body. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The server's answer for an uploaded page, shaped like the real backend's. */
function serverItem(upload: Record<string, unknown>, id = "server-1") {
  return {
    id,
    url: upload.url,
    title: upload.title,
    favicon: null,
    description: null,
    siteName: null,
    canonicalUrl: null,
    lang: null,
    category: upload.category,
    categoryLabel: upload.categoryLabel,
    tags: upload.tags,
    note: upload.note,
    savedAt: upload.savedAt,
    updatedAt: upload.updatedAt,
    syncedAt: "2026-11-27T10:00:01Z",
    extractionStatus: "ok",
    recipeSource: "script",
    recipeProblems: [],
    extractionError: null,
  };
}

/**
 * A fake Pocket server. `answer` decides the response per uploaded page; the
 * default accepts every page.
 */
function fakeServer(answer?: (upload: Record<string, unknown>) => Response | Promise<Response>) {
  const uploads: Record<string, unknown>[] = [];
  const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const upload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    uploads.push(upload);
    return answer ? await answer(upload) : json(serverItem(upload), 201);
  });
  return { fetch, uploads };
}

/** Dependencies around a fake server, with access granted. */
function deps(server: ReturnType<typeof fakeServer>, hasAccess = true): SyncDeps {
  return {
    fetch: server.fetch as unknown as typeof fetch,
    now: () => NOW,
    hasAccess: vi.fn().mockResolvedValue(hasAccess),
  };
}

/** Store a connection with a valid local login. */
async function connect(): Promise<void> {
  const connection: ServerConnection = {
    serverUrl: SERVER,
    provider: "local",
    user: { id: "u1", displayName: "anna" },
    auth: { kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" },
    connectedAt: "2026-11-27T09:00:00Z",
  };
  await fakeBrowser.storage.local.set({ [CONNECTION_KEY]: connection });
}

/** Save one page through the real storage layer. */
async function seedPage(url: string, overrides: Partial<SavePageInput> = {}) {
  return (
    await savePage({
      url,
      title: `Page ${url}`,
      category: "recipes",
      snapshot: { jsonLd: [], text: "Text", capturedAt: "2026-11-27T09:00:00Z", truncated: false },
      ...overrides,
    })
  ).page;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("syncPages", () => {
  it("uploads every unsynced page and marks it synced", async () => {
    await connect();
    const page = await seedPage("https://example.com/a");
    await seedPage("https://example.com/b");
    const server = fakeServer();

    const summary = await syncPages(deps(server));

    expect(summary).toEqual({ synced: 2, failed: 0, remaining: 0 });
    expect((await getPage(page.id))?.sync).toEqual({
      status: "synced",
      serverId: "server-1",
      syncedAt: "2026-11-27T10:00:01Z",
    });
  });

  it("sends the page with its category label and the login token", async () => {
    await connect();
    await seedPage("https://example.com/a");
    const server = fakeServer();

    await syncPages(deps(server));

    const [url, init] = server.fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${SERVER}/api/items`);
    expect(init?.headers).toMatchObject({ Authorization: "Bearer pkt_abc" });
    expect(server.uploads[0]).toMatchObject({ categoryLabel: "Recipes" });
    expect(server.uploads[0]).not.toHaveProperty("sync");
  });

  it("does not upload synced pages again, but changed ones", async () => {
    await connect();
    const page = await seedPage("https://example.com/a");
    await syncPages(deps(fakeServer()));
    await updatePage(page.id, { note: "edited" });
    const server = fakeServer();

    const summary = await syncPages(deps(server));

    expect(server.uploads).toHaveLength(1);
    expect(server.uploads[0]).toMatchObject({ note: "edited" });
    expect(summary.synced).toBe(1);
  });

  it("keeps a page pending if it was edited during its upload", async () => {
    await connect();
    const page = await seedPage("https://example.com/a");
    // The edit lands while the server is still answering.
    const server = fakeServer(async (upload) => {
      await updatePage(page.id, { note: "edited meanwhile" });
      return json(serverItem(upload), 201);
    });

    const summary = await syncPages(deps(server));

    expect(summary.synced).toBe(0);
    expect((await getPage(page.id))?.sync.status).not.toBe("synced");
  });

  it("marks a refused page as failed and continues with the others", async () => {
    await connect();
    const bad = await seedPage("https://example.com/too-big");
    await seedPage("https://example.com/fine");
    const server = fakeServer((upload) =>
      String(upload.url).endsWith("too-big")
        ? json({ detail: "This page is too large to sync." }, 413)
        : json(serverItem(upload), 201),
    );

    const summary = await syncPages(deps(server));

    expect(summary).toEqual({ synced: 1, failed: 1, remaining: 1 });
    expect((await getPage(bad.id))?.sync).toEqual({
      status: "error",
      message: "This page is too large to sync.",
    });
  });

  it("stops when the server is unreachable and changes nothing", async () => {
    await connect();
    const page = await seedPage("https://example.com/a");
    const offline = { ...deps(fakeServer()), fetch: vi.fn().mockRejectedValue(new TypeError()) };

    const summary = await syncPages(offline);

    expect(summary.error).toMatch(/could not be reached/);
    expect(summary.remaining).toBe(1);
    expect((await getPage(page.id))?.sync.status).toBe("local");
  });

  it("stops on a server fault without marking the page as failed", async () => {
    await connect();
    const page = await seedPage("https://example.com/a");

    const summary = await syncPages(deps(fakeServer(() => json({}, 500))));

    expect(summary.error).toMatch(/HTTP 500/);
    expect((await getPage(page.id))?.sync.status).toBe("local");
  });

  it("logs out when the server no longer accepts the login", async () => {
    await connect();
    await seedPage("https://example.com/a");

    const summary = await syncPages(deps(fakeServer(() => json({ detail: "x" }, 401))));

    expect(summary.error).toMatch(/log in again/);
    expect(await getConnection()).toBeUndefined();
  });

  it("explains that a connection is needed", async () => {
    await seedPage("https://example.com/a");
    const server = fakeServer();

    const summary = await syncPages(deps(server));

    expect(summary).toEqual({
      synced: 0,
      failed: 0,
      remaining: 1,
      error: "Not connected to a server.",
    });
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it("stops when the user revoked the access to the server", async () => {
    await connect();
    await seedPage("https://example.com/a");
    const server = fakeServer();

    const summary = await syncPages(deps(server, false));

    expect(summary.error).toMatch(/no access/);
    expect(server.fetch).not.toHaveBeenCalled();
  });
});

describe("sync state after logout", () => {
  it("resets every page to not synced when the connection ends", async () => {
    await connect();
    await seedPage("https://example.com/a");
    await syncPages(deps(fakeServer()));
    const { disconnect } = await import("./connection");

    await disconnect({ fetch: vi.fn().mockResolvedValue(new Response(null)), now: () => NOW });

    expect((await getPages()).map((page) => page.sync.status)).toEqual(["local"]);
  });
});

describe("runSync", () => {
  it("joins a running sync instead of starting a second one", async () => {
    await connect();
    await seedPage("https://example.com/a");
    const server = fakeServer();

    const [first, second] = await Promise.all([runSync(deps(server)), runSync(deps(server))]);

    expect(server.uploads).toHaveLength(1);
    expect(second).toEqual(first);
  });
});

describe("helpers", () => {
  it("recognises only the sync message", () => {
    expect(isSyncRequest({ type: "pocket:sync" })).toBe(true);
    expect(isSyncRequest({ type: "other" })).toBe(false);
    expect(isSyncRequest("pocket:sync")).toBe(false);
    expect(isSyncRequest(null)).toBe(false);
  });

  it.each<[SyncSummary, string]>([
    [{ synced: 3, failed: 0, remaining: 0 }, "Done: 3 synced."],
    [{ synced: 1, failed: 1, remaining: 1 }, "Done: 1 synced, 1 failed, 1 still to sync."],
    [
      { synced: 0, failed: 0, remaining: 2, error: "Offline." },
      "Offline. (0 synced, 2 still to sync)",
    ],
  ])("describes %j", (summary, text) => {
    expect(describeSync(summary)).toBe(text);
  });
});
