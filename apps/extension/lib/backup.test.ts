/**
 * Tests for the JSON backup (export, validation, preview, merge, import).
 *
 * They run on WXT's in-memory fake browser. Files are plain strings and the
 * "download" is a stubbed `URL.createObjectURL`, so nothing touches the disk.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { CategoryDefinition, SavedPage } from "@project-pocket/shared";
import { setAutoSync } from "./auto-sync";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  BackupError,
  applyImport,
  backupFileName,
  buildBackup,
  downloadTextFile,
  exportPocket,
  parseBackup,
  planImport,
  previewImport,
} from "./backup";
import { CONNECTION_KEY } from "./connection";
import { addCategory, getCategories, getPage, getPages, savePage } from "./storage";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A valid page; tests override single fields. */
function makePage(overrides: Partial<SavedPage> = {}): SavedPage {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    url: "https://example.com/soup",
    title: "Soup",
    category: "recipes",
    tags: ["dinner"],
    note: "",
    savedAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    snapshot: {
      jsonLd: [],
      text: "text",
      capturedAt: "2026-10-01T10:00:00.000Z",
      truncated: false,
    },
    sync: { status: "local" },
    ...overrides,
  };
}

/** Build the text of a backup file. */
function fileOf(pages: unknown[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: "2026-12-13T10:00:00.000Z",
    pages,
    categories: [],
    settings: { autoSync: true, quickSaveCategory: "other" },
    ...extra,
  });
}

/** Put a page straight into storage. */
async function store(page: SavedPage): Promise<void> {
  await fakeBrowser.storage.local.set({ [`pocket:v1:page:${page.id}`]: page });
}

const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const categories: CategoryDefinition[] = [{ id: "other", label: "Other" }];

describe("export", () => {
  it("contains pages, custom categories and settings but no login", async () => {
    await savePage({
      url: "https://example.com/a#x",
      title: "A",
      category: "recipes",
      snapshot: { jsonLd: [], text: "t", capturedAt: "2026-10-01T10:00:00.000Z", truncated: false },
    });
    await addCategory("Soups");
    await setAutoSync(false);
    await fakeBrowser.storage.local.set({
      [CONNECTION_KEY]: { accessToken: "SECRET-TOKEN", serverUrl: "https://pocket.example.org" },
    });

    const backup = await buildBackup(new Date("2026-12-13T10:00:00.000Z"));
    const text = JSON.stringify(backup);

    expect(backup.format).toBe(BACKUP_FORMAT);
    expect(backup.version).toBe(BACKUP_VERSION);
    expect(backup.exportedAt).toBe("2026-12-13T10:00:00.000Z");
    expect(backup.pages).toHaveLength(1);
    expect(backup.categories.map((c) => c.label)).toEqual(["Soups"]);
    expect(backup.settings).toEqual({ autoSync: false, quickSaveCategory: "other" });
    expect(text).not.toContain("SECRET-TOKEN");
    expect(text).not.toContain("pocket.example.org");
  });

  it("resets the sync state so no server id leaves the browser", async () => {
    await store(makePage({ sync: { status: "synced", serverId: "srv-1", syncedAt: "x" } }));
    const backup = await buildBackup();
    expect(backup.pages[0]!.sync).toEqual({ status: "local" });
    expect(JSON.stringify(backup)).not.toContain("srv-1");
  });

  it("names the file after the date", () => {
    expect(backupFileName(new Date("2026-12-13T23:00:00.000Z"))).toBe(
      "pocket-backup-2026-12-13.json",
    );
  });

  it("downloads through a blob link and releases the address", async () => {
    // jsdom has no object URLs; define stubs so no real download happens.
    const create = vi.fn(() => "blob:fake");
    const revoke = vi.fn();
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    downloadTextFile("x.json", "{}");
    expect(create).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:fake");
    expect(document.querySelector("a[download]")).toBeNull();

    // exportPocket wires build + download together.
    const backup = await exportPocket(new Date("2026-12-13T10:00:00.000Z"));
    expect(backup.pages).toEqual([]);
    expect(click).toHaveBeenCalledTimes(2);
  });
});

describe("parseBackup", () => {
  it("accepts a valid file", () => {
    const parsed = parseBackup(fileOf([makePage()]));
    expect(parsed.pages).toHaveLength(1);
    expect(parsed.skipped).toBe(0);
  });

  it.each([
    ["not json", "{nope", /not valid JSON/],
    ["an array", "[]", /not a Pocket backup/],
    ["a foreign json", '{"hello":1}', /not a Pocket backup/],
    ["a future version", fileOf([], { version: 99 }), /Unsupported backup version 99/],
    ["no page list", fileOf([], { pages: "x" }), /no list of pages/],
  ])("rejects %s with a clear message", (_name, text, message) => {
    expect(() => parseBackup(text)).toThrow(BackupError);
    expect(() => parseBackup(text)).toThrow(message);
  });

  it("skips and counts invalid records instead of failing", () => {
    const text = fileOf([makePage(), { id: "broken" }, makePage({ url: "not a url", id: "x" })], {
      categories: [{ id: "recipes", label: "Built-in" }, { nope: 1 }],
    });
    const parsed = parseBackup(text);
    expect(parsed.pages).toHaveLength(1);
    expect(parsed.skipped).toBe(4);
  });

  it("skips pages that are too large to store", () => {
    const big = makePage({ note: "x".repeat(250_000) });
    expect(parseBackup(fileOf([big])).skipped).toBe(1);
  });
});

describe("planImport", () => {
  it("adds new pages as unsynced and counts them", () => {
    const page = makePage({ sync: { status: "error", message: "m" } });
    const plan = planImport(parseBackup(fileOf([page])), [], categories);
    expect(plan.summary).toMatchObject({ pagesInFile: 1, newPages: 1, duplicates: 0 });
    expect(plan.writes[0]!.sync).toEqual({ status: "local" });
  });

  it("matches by normalised URL (fragment ignored) and keeps a newer local page", () => {
    const local = makePage({ id: OTHER_ID, updatedAt: "2026-11-01T00:00:00.000Z" });
    const incoming = makePage({ url: "https://example.com/soup#top" });
    const plan = planImport(parseBackup(fileOf([incoming])), [local], categories);
    expect(plan.summary).toMatchObject({ duplicates: 1, updatedPages: 0, newPages: 0 });
    expect(plan.writes).toEqual([]);
  });

  it("keeps the local page on equal timestamps", () => {
    const plan = planImport(
      parseBackup(fileOf([makePage()])),
      [makePage({ id: OTHER_ID })],
      categories,
    );
    expect(plan.writes).toEqual([]);
  });

  it("replaces an older local page, keeping id, savedAt and the server id", () => {
    const local = makePage({
      id: OTHER_ID,
      savedAt: "2026-09-01T00:00:00.000Z",
      sync: { status: "synced", serverId: "srv-1", syncedAt: "s" },
    });
    const incoming = makePage({ title: "New title", updatedAt: "2026-11-01T00:00:00.000Z" });
    const plan = planImport(parseBackup(fileOf([incoming])), [local], categories);
    expect(plan.summary.updatedPages).toBe(1);
    expect(plan.writes[0]).toMatchObject({
      id: local.id,
      savedAt: local.savedAt,
      title: "New title",
      sync: { status: "pending", serverId: "srv-1" },
    });
  });

  it("keeps only the newest of two pages with the same URL inside the file", () => {
    const older = makePage({ id: "33333333-3333-4333-8333-333333333333", title: "old" });
    const newer = makePage({ title: "new", updatedAt: "2026-11-01T00:00:00.000Z" });
    const plan = planImport(parseBackup(fileOf([older, newer])), [], categories);
    expect(plan.writes.map((p) => p.title)).toEqual(["new"]);
  });

  it("gives a new id when the file's id belongs to another local page", () => {
    const local = makePage({ url: "https://example.com/other" });
    const plan = planImport(parseBackup(fileOf([makePage()])), [local], categories);
    expect(plan.writes[0]!.id).not.toBe(local.id);
  });

  it("creates new categories, maps same-label ones and falls back to other", () => {
    const text = fileOf(
      [
        makePage({ category: "custom:aaa" }),
        makePage({ id: OTHER_ID, url: "https://example.com/b", category: "custom:bbb" }),
        makePage({
          id: "55555555-5555-4555-8555-555555555555",
          url: "https://example.com/c",
          category: "custom:ghost",
        }),
      ],
      {
        categories: [
          { id: "custom:aaa", label: "Soups" },
          { id: "custom:bbb", label: "OTHER" },
        ],
      },
    );
    const plan = planImport(parseBackup(text), [], categories);
    expect(plan.newCategories.map((c) => c.id)).toEqual(["custom:aaa"]);
    const byUrl = Object.fromEntries(plan.writes.map((p) => [p.url, p.category]));
    expect(byUrl["https://example.com/soup"]).toBe("custom:aaa");
    expect(byUrl["https://example.com/b"]).toBe("other");
    expect(byUrl["https://example.com/c"]).toBe("other");
  });
});

describe("applyImport", () => {
  it("writes pages and categories and never deletes existing pages", async () => {
    await store(makePage({ id: OTHER_ID, url: "https://example.com/keep" }));
    const text = fileOf([makePage({ category: "custom:aaa" })], {
      categories: [{ id: "custom:aaa", label: "Soups" }],
    });

    const plan = await previewImport(text);
    expect(plan.summary).toMatchObject({ newPages: 1, newCategories: 1 });
    await applyImport(plan);

    expect((await getPages()).map((p) => p.url).sort()).toEqual([
      "https://example.com/keep",
      "https://example.com/soup",
    ]);
    expect((await getCategories()).some((c) => c.label === "Soups")).toBe(true);
    // "local" is what makes auto sync upload the page (needsSync).
    expect((await getPage(makePage().id))!.sync).toEqual({ status: "local" });
  });

  it("changes nothing for an invalid file", async () => {
    await expect(previewImport("garbage")).rejects.toThrow(BackupError);
    expect(await getPages()).toEqual([]);
  });

  it("does nothing for an empty plan and reports write errors", async () => {
    const set = vi.spyOn(fakeBrowser.storage.local, "set");
    await applyImport(planImport({ pages: [], categories: [], skipped: 0 }, [], []));
    expect(set).not.toHaveBeenCalled();

    set.mockRejectedValueOnce(new Error("QUOTA_BYTES"));
    const plan = planImport(parseBackup(fileOf([makePage()])), [], []);
    await expect(applyImport(plan)).rejects.toThrow(/QUOTA_BYTES/);
  });
});
