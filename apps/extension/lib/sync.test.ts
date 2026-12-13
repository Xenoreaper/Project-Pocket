/**
 * Tests for the sync of saved pages.
 *
 * Pages and the connection live in WXT's in-memory fake browser; a fake
 * `fetch` plays the Pocket server and answers like the real `POST /api/items`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { CONNECTION_KEY, getConnection, type ServerConnection } from "./connection";
import {
  deletePage,
  getPage,
  getPages,
  getTombstones,
  savePage,
  updatePage,
  type SavePageInput,
} from "./storage";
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
function fakeServer(
  answer?: (upload: Record<string, unknown>) => Response | Promise<Response>,
  answerDelete: (serverId: string) => Response = () => new Response(null, { status: 204 }),
) {
  const uploads: Record<string, unknown>[] = [];
  /** Server IDs of the `DELETE` requests, in the order they arrived. */
  const deletes: string[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      const serverId = String(input).split("/").pop() ?? "";
      deletes.push(serverId);
      return answerDelete(serverId);
    }
    const upload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    uploads.push(upload);
    return answer ? await answer(upload) : json(serverItem(upload), 201);
  });
  return { fetch, uploads, deletes };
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

    expect(summary).toEqual({ synced: 2, failed: 0, deleted: 0, remaining: 0 });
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

    expect(summary).toEqual({ synced: 1, failed: 1, deleted: 0, remaining: 1 });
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
      deleted: 0,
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

/** Save a page and sync it, so it has a server copy (server ID "server-1"). */
async function syncedPage(url: string) {
  const page = await seedPage(url);
  await syncPages(deps(fakeServer()));
  return page;
}

describe("deleting synced pages (#19)", () => {
  it("sends DELETE for a deleted synced page and forgets the tombstone on 204", async () => {
    /** The whole round trip: delete locally, sync, the server hears about it. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await deletePage(page.id);
    const server = fakeServer();

    const summary = await syncPages(deps(server));

    expect(server.deletes).toEqual(["server-1"]);
    const [url, init] = server.fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${SERVER}/api/items/server-1`);
    expect(init?.headers).toMatchObject({ Authorization: "Bearer pkt_abc" });
    expect(summary).toEqual({ synced: 0, failed: 0, deleted: 1, remaining: 0 });
    expect(await getTombstones()).toEqual([]);
  });

  it("treats 404 (already gone) like success", async () => {
    /** Deleted in the web app first, or an earlier answer got lost. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await deletePage(page.id);
    const server = fakeServer(undefined, () => new Response(null, { status: 404 }));

    const summary = await syncPages(deps(server));

    expect(summary.deleted).toBe(1);
    expect(await getTombstones()).toEqual([]);
  });

  it("keeps the tombstone on a server error and stops", async () => {
    /** 5xx: the same request may work later, so it is retried at the next sync. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await deletePage(page.id);
    const server = fakeServer(undefined, () => new Response(null, { status: 503 }));

    const summary = await syncPages(deps(server));

    expect(summary.error).toMatch(/HTTP 503/);
    expect(summary.remaining).toBe(1);
    expect(await getTombstones()).toHaveLength(1);
  });

  it("keeps the tombstone when offline and sends it with the next sync", async () => {
    /** The acceptance case: delete offline, sync later. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await deletePage(page.id);
    const offline = { ...deps(fakeServer()), fetch: vi.fn().mockRejectedValue(new TypeError()) };

    const failed = await syncPages(offline);
    expect(failed.error).toMatch(/could not be reached/);
    expect(await getTombstones()).toHaveLength(1);

    const server = fakeServer();
    const later = await syncPages(deps(server));
    expect(server.deletes).toEqual(["server-1"]);
    expect(later.deleted).toBe(1);
    expect(await getTombstones()).toEqual([]);
  });

  it("stops on 401, logs out and drops the tombstones", async () => {
    /** An expired login ends the connection; the deletion was meant for that login. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await deletePage(page.id);
    const server = fakeServer(undefined, () => new Response(null, { status: 401 }));

    const summary = await syncPages(deps(server));

    expect(summary.error).toMatch(/log in again/);
    expect(await getConnection()).toBeUndefined();
    expect(await getTombstones()).toEqual([]);
  });

  it("keeps the tombstone on another refusal but still uploads pages", async () => {
    /** E.g. a proxy answering 405: one stuck deletion must not block the uploads. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await deletePage(page.id);
    await seedPage("https://example.com/b");
    const server = fakeServer(undefined, () => new Response(null, { status: 405 }));

    const summary = await syncPages(deps(server));

    expect(summary).toEqual({ synced: 1, failed: 1, deleted: 0, remaining: 1 });
    expect(await getTombstones()).toHaveLength(1);
  });

  it("never sends DELETE for a page that was not synced", async () => {
    /** The page is simply gone; the server never saw it. */
    await connect();
    const page = await seedPage("https://example.com/a");
    await deletePage(page.id);
    const server = fakeServer();

    await syncPages(deps(server));

    expect(server.fetch).not.toHaveBeenCalled();
  });

  it("deletes the server copy of a synced page that was edited before the delete", async () => {
    /** The edit made the page "pending", but it still knows its server copy. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await updatePage(page.id, { note: "changed" });
    await deletePage(page.id);
    const server = fakeServer();

    await syncPages(deps(server));

    expect(server.deletes).toEqual(["server-1"]);
    expect(server.uploads).toEqual([]);
  });

  it("deletes first, then uploads a page that was saved again after the deletion", async () => {
    /** Re-saved URL: the old item must go before the new page is uploaded. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await deletePage(page.id);
    await seedPage("https://example.com/a");
    const order: string[] = [];
    const server = fakeServer(
      (upload) => {
        order.push("upload");
        return json(serverItem(upload, "server-2"), 201);
      },
      () => {
        order.push("delete");
        return new Response(null, { status: 204 });
      },
    );

    const summary = await syncPages(deps(server));

    expect(order).toEqual(["delete", "upload"]);
    expect(summary).toEqual({ synced: 1, failed: 0, deleted: 1, remaining: 0 });
    expect((await getPages())[0]?.sync).toMatchObject({ status: "synced", serverId: "server-2" });
  });

  it("clears the tombstones when the user logs out", async () => {
    /** The next login may be another server or account. */
    await connect();
    const page = await syncedPage("https://example.com/a");
    await deletePage(page.id);
    const { disconnect } = await import("./connection");

    await disconnect({ fetch: vi.fn().mockResolvedValue(new Response(null)), now: () => NOW });

    expect(await getTombstones()).toEqual([]);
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
    [{ synced: 3, failed: 0, deleted: 0, remaining: 0 }, "Done: 3 synced."],
    [
      { synced: 0, failed: 0, deleted: 2, remaining: 0 },
      "Done: 0 synced, 2 deleted on the server.",
    ],
    [
      { synced: 1, failed: 1, deleted: 0, remaining: 1 },
      "Done: 1 synced, 1 failed, 1 still to sync.",
    ],
    [
      { synced: 0, failed: 0, deleted: 0, remaining: 2, error: "Offline." },
      "Offline. (0 synced, 2 still to sync)",
    ],
  ])("describes %j", (summary, text) => {
    expect(describeSync(summary)).toBe(text);
  });
});
