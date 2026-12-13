/**
 * Tests for the local pocket storage layer.
 *
 * WXT's Vitest plugin replaces the real `browser` object with an in-memory
 * fake browser, so these tests exercise the same API calls the extension uses
 * without touching a real profile or the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { PageSnapshot } from "@project-pocket/shared";
import {
  CATEGORY_KEY_PREFIX,
  MAX_STORED_PAGE_BYTES,
  PAGE_KEY_PREFIX,
  StorageError,
  addCategory,
  deleteCategory,
  clearTombstones,
  deletePage,
  getTombstones,
  isDeletedPage,
  removeTombstone,
  serverIdOf,
  getCategories,
  getPage,
  getPages,
  needsSync,
  normalizeTags,
  normalizeUrl,
  renameCategory,
  resetSyncStates,
  savePage,
  setSyncState,
  updatePage,
  type SavePageInput,
} from "./storage";

/** Build a small valid capture for tests. */
function makeSnapshot(overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    jsonLd: [{ "@type": "Recipe", name: "Test soup" }],
    text: "Ingredients and instructions",
    capturedAt: "2026-10-22T10:00:00.000Z",
    truncated: false,
    ...overrides,
  };
}

/** Build a valid save input; individual tests override only what they need. */
function makeInput(overrides: Partial<SavePageInput> = {}): SavePageInput {
  return {
    url: "https://example.com/recipe#ingredients",
    title: "Test soup",
    category: "recipes",
    favicon: "https://example.com/favicon.ico",
    description: "A test recipe",
    siteName: "Example",
    canonicalUrl: "https://example.com/recipe",
    lang: "en",
    snapshot: makeSnapshot(),
    ...overrides,
  };
}

beforeEach(() => {
  // Freeze the clock so savedAt/updatedAt assertions are deterministic.
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-22T10:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("normalizeUrl", () => {
  it("removes the fragment and keeps the query string", () => {
    expect(normalizeUrl("https://example.com/recipe?id=42#steps")).toBe(
      "https://example.com/recipe?id=42",
    );
  });

  it("makes a relative-looking URL absolute and adds the root slash", () => {
    expect(normalizeUrl("https://example.com")).toBe("https://example.com/");
  });

  it("removes tracking parameters but keeps content parameters", () => {
    expect(normalizeUrl("https://example.com/r?id=42&utm_source=nl&fbclid=abc#top")).toBe(
      "https://example.com/r?id=42",
    );
  });

  it("rejects values that are not URLs", () => {
    expect(() => normalizeUrl("not a url")).toThrow(StorageError);
  });
});

describe("normalizeTags", () => {
  it("trims, collapses whitespace and deduplicates case-insensitively", () => {
    expect(normalizeTags(["  quick  dinner ", "Quick Dinner", "pasta", "pasta"])).toEqual([
      "quick dinner",
      "pasta",
    ]);
  });

  it("drops empty tags", () => {
    expect(normalizeTags(["", "   "])).toEqual([]);
  });

  it("rejects tags that are too long", () => {
    expect(() => normalizeTags(["x".repeat(41)])).toThrow(/at most 40/i);
  });

  it("rejects too many tags", () => {
    expect(() => normalizeTags(Array.from({ length: 21 }, (_, index) => `tag-${index}`))).toThrow(
      /at most 20/i,
    );
  });
});

describe("savePage", () => {
  it("creates a page with identity, timestamps and empty user fields", async () => {
    const result = await savePage(makeInput());

    expect(result.created).toBe(true);
    expect(result.page.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(result.page.url).toBe("https://example.com/recipe");
    expect(result.page.savedAt).toBe("2026-10-22T10:00:00.000Z");
    expect(result.page.updatedAt).toBe("2026-10-22T10:00:00.000Z");
    expect(result.page.tags).toEqual([]);
    expect(result.page.note).toBe("");
    expect(result.page.sync).toEqual({ status: "local" });

    // The record is actually in the fake browser, under the versioned key.
    const stored = await fakeBrowser.storage.local.get(`${PAGE_KEY_PREFIX}${result.page.id}`);
    expect(stored[`${PAGE_KEY_PREFIX}${result.page.id}`]).toEqual(result.page);
    expect(await getPages()).toEqual([result.page]);
  });

  it("falls back to the URL when the page has no title", async () => {
    const result = await savePage(makeInput({ title: "   " }));

    expect(result.page.title).toBe("https://example.com/recipe");
  });

  it("merges a save that differs only by tracking parameters, keeping tags and note", async () => {
    // A record saved before tracking removal existed: its stored URL still has utm_*.
    const first = await savePage(makeInput({ url: "https://example.com/recipe?id=1" }));
    await updatePage(first.page.id, { tags: ["soup"], note: "Keep me" });
    const key = `${PAGE_KEY_PREFIX}${first.page.id}`;
    const old = (await fakeBrowser.storage.local.get(key))[key] as Record<string, unknown>;
    await fakeBrowser.storage.local.set({
      [key]: { ...old, url: "https://example.com/recipe?id=1&utm_source=nl" },
    });

    const second = await savePage(
      makeInput({ url: "https://example.com/recipe?fbclid=zz&id=1#top" }),
    );

    expect(second.created).toBe(false);
    expect(second.page.id).toBe(first.page.id);
    expect(second.page.url).toBe("https://example.com/recipe?id=1"); // cleaned URL is stored
    expect(second.page.tags).toEqual(["soup"]);
    expect(second.page.note).toBe("Keep me");
    expect(await getPages()).toHaveLength(1);
  });

  it("keeps pages whose content parameters differ as separate records", async () => {
    await savePage(makeInput({ url: "https://example.com/list?page=1&utm_source=a" }));
    const second = await savePage(
      makeInput({ url: "https://example.com/list?page=2&utm_source=a" }),
    );

    expect(second.created).toBe(true);
    expect(await getPages()).toHaveLength(2);
  });

  it("updates an existing page with the same normalised URL instead of duplicating it", async () => {
    const first = await savePage(makeInput());
    await updatePage(first.page.id, { tags: ["soup", "quick"], note: "Try this" });

    // Same page, different fragment and a changed title/category/snapshot.
    vi.setSystemTime(new Date("2026-10-22T11:00:00.000Z"));
    const second = await savePage(
      makeInput({
        url: "https://example.com/recipe#other-fragment",
        title: "Updated soup",
        category: "diy",
        snapshot: makeSnapshot({ text: "Updated content" }),
      }),
    );

    expect(second.created).toBe(false);
    expect(second.page.id).toBe(first.page.id);
    expect(second.page.savedAt).toBe(first.page.savedAt);
    expect(second.page.updatedAt).toBe("2026-10-22T11:00:00.000Z");
    expect(second.page.title).toBe("Updated soup");
    expect(second.page.category).toBe("diy");
    expect(second.page.snapshot.text).toBe("Updated content");
    // User-owned fields survive a repeated save.
    expect(second.page.tags).toEqual(["soup", "quick"]);
    expect(second.page.note).toBe("Try this");
    expect(await getPages()).toHaveLength(1);
  });

  it("keeps pages with different query strings separate", async () => {
    await savePage(makeInput({ url: "https://example.com/recipe?id=1" }));
    const second = await savePage(makeInput({ url: "https://example.com/recipe?id=2" }));

    expect(second.created).toBe(true);
    expect(await getPages()).toHaveLength(2);
  });

  it("rejects an unknown category", async () => {
    await expect(savePage(makeInput({ category: "music" as never }))).rejects.toThrow(
      /unknown category/i,
    );
  });

  it("rejects a malformed snapshot", async () => {
    await expect(savePage(makeInput({ snapshot: { text: "nope" } as never }))).rejects.toThrow(
      /snapshot is malformed/i,
    );
  });

  it("rejects a page that exceeds the per-record size limit", async () => {
    await expect(
      savePage(makeInput({ snapshot: makeSnapshot({ text: "x".repeat(MAX_STORED_PAGE_BYTES) }) })),
    ).rejects.toThrow(/too large/i);
  });

  it("turns a raw storage error into a StorageError", async () => {
    vi.spyOn(fakeBrowser.storage.local, "set").mockRejectedValue(new Error("quota exceeded"));
    const operation = savePage(makeInput());

    await expect(operation).rejects.toBeInstanceOf(StorageError);
    await expect(operation).rejects.toThrow(/could not save/i);
  });
});

describe("getPages", () => {
  it("returns pages newest first", async () => {
    const first = await savePage(makeInput({ url: "https://example.com/one", title: "One" }));
    vi.setSystemTime(new Date("2026-10-22T11:00:00.000Z"));
    const second = await savePage(makeInput({ url: "https://example.com/two", title: "Two" }));

    expect((await getPages()).map((page) => page.id)).toEqual([second.page.id, first.page.id]);
  });

  it("skips corrupted records instead of crashing the popup", async () => {
    await fakeBrowser.storage.local.set({ [`${PAGE_KEY_PREFIX}broken`]: { id: "broken" } });

    await expect(getPages()).resolves.toEqual([]);
  });
});

describe("getPage", () => {
  it("returns a page by id and undefined for an unknown id", async () => {
    const saved = await savePage(makeInput());

    expect(await getPage(saved.page.id)).toEqual(saved.page);
    expect(await getPage("missing")).toBeUndefined();
  });
});

describe("updatePage", () => {
  it("updates category, tags and note and bumps updatedAt", async () => {
    const saved = await savePage(makeInput());
    vi.setSystemTime(new Date("2026-10-22T12:00:00.000Z"));

    const updated = await updatePage(saved.page.id, {
      category: "lyrics",
      tags: ["  Song  ", "song", "chords"],
      note: "  Learn the bridge  ",
    });

    expect(updated?.category).toBe("lyrics");
    expect(updated?.tags).toEqual(["Song", "chords"]);
    expect(updated?.note).toBe("Learn the bridge");
    expect(updated?.updatedAt).toBe("2026-10-22T12:00:00.000Z");
    expect(updated?.savedAt).toBe(saved.page.savedAt);
    expect(await getPage(saved.page.id)).toEqual(updated);
  });

  it("returns undefined when the page no longer exists", async () => {
    expect(await updatePage("missing", { note: "x" })).toBeUndefined();
  });

  it("rejects an invalid category", async () => {
    const saved = await savePage(makeInput());

    await expect(updatePage(saved.page.id, { category: "music" as never })).rejects.toThrow(
      /unknown category/i,
    );
  });
});

describe("deletePage", () => {
  it("removes a page and reports whether it existed", async () => {
    const saved = await savePage(makeInput());

    expect(await deletePage(saved.page.id)).toBe(true);
    expect(await getPage(saved.page.id)).toBeUndefined();
    expect(await deletePage(saved.page.id)).toBe(false);
  });

  it("leaves no tombstone for a page that was never synced", async () => {
    const saved = await savePage(makeInput());

    await deletePage(saved.page.id);

    expect(await getTombstones()).toEqual([]);
  });

  it("leaves a tombstone for a synced page", async () => {
    const { page } = await savePage(makeInput());
    await setSyncState(
      page.id,
      { status: "synced", serverId: "s1", syncedAt: "x" },
      page.updatedAt,
    );

    await deletePage(page.id);

    expect(await getPage(page.id)).toBeUndefined();
    const [tombstone] = await getTombstones();
    expect(tombstone).toMatchObject({ id: page.id, serverId: "s1", url: page.url });
    expect(isDeletedPage(tombstone)).toBe(true);
  });

  it("keeps the server ID of a synced page that was edited, and tombstones it", async () => {
    const { page } = await savePage(makeInput());
    await setSyncState(
      page.id,
      { status: "synced", serverId: "s1", syncedAt: "x" },
      page.updatedAt,
    );
    await updatePage(page.id, { note: "changed" });

    await deletePage(page.id);

    expect((await getTombstones()).map((t) => t.serverId)).toEqual(["s1"]);
  });

  it("leaves no tombstone for a failed (never synced) page", async () => {
    const { page } = await savePage(makeInput());
    await setSyncState(page.id, { status: "error", message: "too large" }, page.updatedAt);

    await deletePage(page.id);

    expect(await getTombstones()).toEqual([]);
  });

  it("removes one tombstone, clears all, and skips invalid records", async () => {
    for (const url of ["https://example.com/a", "https://example.com/b"]) {
      const { page } = await savePage(makeInput({ url }));
      await setSyncState(
        page.id,
        { status: "synced", serverId: `s-${url}`, syncedAt: "x" },
        page.updatedAt,
      );
      await deletePage(page.id);
    }
    await fakeBrowser.storage.local.set({ "pocket:v1:deleted:broken": { id: 5 } });
    const [first] = await getTombstones();
    expect(await getTombstones()).toHaveLength(2);

    await removeTombstone(first!.id);
    expect(await getTombstones()).toHaveLength(1);

    await clearTombstones();
    expect(await getTombstones()).toEqual([]);
  });

  it("drops the tombstones when the sync states are reset (logout)", async () => {
    const { page } = await savePage(makeInput());
    await setSyncState(
      page.id,
      { status: "synced", serverId: "s1", syncedAt: "x" },
      page.updatedAt,
    );
    await deletePage(page.id);

    await resetSyncStates();

    expect(await getTombstones()).toEqual([]);
  });

  it("reads the server ID only from synced and pending pages", async () => {
    const { page } = await savePage(makeInput());
    expect(serverIdOf(page)).toBeUndefined();
    expect(serverIdOf({ ...page, sync: { status: "pending" } })).toBeUndefined();
    expect(serverIdOf({ ...page, sync: { status: "pending", serverId: "s" } })).toBe("s");
  });
});

describe("categories", () => {
  it("returns all built-in categories by default", async () => {
    expect((await getCategories()).map((category) => category.id)).toEqual([
      "recipes",
      "diy",
      "lyrics",
      "other",
    ]);
  });

  it("creates, stores and returns a custom category", async () => {
    const category = await addCategory("  Weekend   cooking ");

    expect(category.id).toMatch(/^custom:/);
    expect(category.label).toBe("Weekend cooking");
    expect(await getCategories()).toContainEqual(category);
    expect(
      await fakeBrowser.storage.local.get(`${CATEGORY_KEY_PREFIX}${category.id}`),
    ).toHaveProperty(`${CATEGORY_KEY_PREFIX}${category.id}`, category);
  });

  it("rejects duplicate labels case-insensitively", async () => {
    await addCategory("Weekend cooking");

    await expect(addCategory("weekend COOKING")).rejects.toThrow(/already exists/i);
  });

  it("rejects labels that duplicate a built-in category", async () => {
    await expect(addCategory("recipes")).rejects.toThrow(/already exists/i);
  });

  it("rejects empty and overly long labels", async () => {
    await expect(addCategory("   ")).rejects.toThrow(/needs a name/i);
    await expect(addCategory("x".repeat(41))).rejects.toThrow(/at most 40/i);
  });

  it("skips corrupted custom category records", async () => {
    await fakeBrowser.storage.local.set({
      [`${CATEGORY_KEY_PREFIX}broken`]: { id: "broken", label: "" },
    });

    expect((await getCategories()).map((category) => category.id)).toEqual([
      "recipes",
      "diy",
      "lyrics",
      "other",
    ]);
  });
});

describe("renameCategory", () => {
  it("changes the label but keeps the ID, so pages stay valid", async () => {
    const category = await addCategory("Weekend cooking");
    // A page in this category must keep working after the rename.
    const { page } = await savePage(makeInput({ category: category.id }));
    vi.setSystemTime(new Date("2026-10-22T11:00:00.000Z"));

    const renamed = await renameCategory(category.id, "  Sunday   baking ");

    expect(renamed).toEqual({ id: category.id, label: "Sunday baking" });
    // Same key in storage, new label — the context menu rebuilds from it.
    const stored = await fakeBrowser.storage.local.get(`${CATEGORY_KEY_PREFIX}${category.id}`);
    expect(stored[`${CATEGORY_KEY_PREFIX}${category.id}`]).toEqual(renamed);
    expect((await getCategories()).find((entry) => entry.id === category.id)?.label).toBe(
      "Sunday baking",
    );
    // The page was not rewritten: same ID, same timestamps, still valid.
    expect((await getPage(page.id))?.category).toBe(category.id);
    expect((await getPage(page.id))?.updatedAt).toBe("2026-10-22T10:00:00.000Z");
  });

  it("allows renaming to the same name with different capitalisation", async () => {
    const category = await addCategory("Weekend cooking");

    await expect(renameCategory(category.id, "WEEKEND cooking")).resolves.toEqual({
      id: category.id,
      label: "WEEKEND cooking",
    });
  });

  it("rejects duplicates among the other categories, case-insensitively", async () => {
    const first = await addCategory("Weekend cooking");
    const second = await addCategory("Baking");

    await expect(renameCategory(second.id, "weekend COOKING")).rejects.toThrow(/already exists/i);
    // A built-in label is a duplicate, too.
    await expect(renameCategory(second.id, "Recipes")).rejects.toThrow(/already exists/i);
    await expect(renameCategory(first.id, "Baking")).rejects.toThrow(/already exists/i);
  });

  it("rejects built-in categories", async () => {
    await expect(renameCategory("recipes", "Meals")).rejects.toThrow(/built-in/i);
  });

  it("rejects unknown and invalid IDs", async () => {
    await expect(renameCategory("custom:does-not-exist", "Meals")).rejects.toThrow(
      /no longer exists/i,
    );
    await expect(renameCategory("music" as never, "Meals")).rejects.toThrow(/built-in/i);
  });

  it("rejects empty and overly long labels", async () => {
    const category = await addCategory("Weekend cooking");

    await expect(renameCategory(category.id, "   ")).rejects.toThrow(/needs a name/i);
    await expect(renameCategory(category.id, "x".repeat(41))).rejects.toThrow(/at most 40/i);
  });
});

describe("deleteCategory", () => {
  it("removes the definition and moves its pages through the update path", async () => {
    const category = await addCategory("Weekend cooking");
    const first = (await savePage(makeInput({ category: category.id }))).page;
    const second = (
      await savePage(makeInput({ url: "https://example.com/other", category: category.id }))
    ).page;
    // A page in another category must not be touched. It sits in `lyrics`,
    // which differs from the move target, so an accidental move would change
    // its category and this assertion would fail.
    const keeper = (
      await savePage(makeInput({ url: "https://example.com/keep", category: "lyrics" }))
    ).page;
    // A synced page must become `pending` after the move, like any edit.
    await setSyncState(
      first.id,
      { status: "synced", serverId: "s1", syncedAt: "x" },
      first.updatedAt,
    );
    vi.setSystemTime(new Date("2026-10-22T11:00:00.000Z"));

    await deleteCategory(category.id, "recipes");

    // The definition is gone from storage.
    expect(await fakeBrowser.storage.local.get(`${CATEGORY_KEY_PREFIX}${category.id}`)).toEqual({});
    expect((await getCategories()).some((entry) => entry.id === category.id)).toBe(false);

    const movedFirst = await getPage(first.id);
    const movedSecond = await getPage(second.id);
    // Both pages moved and got a fresh `updatedAt` (the sync upload watches it).
    expect(movedFirst?.category).toBe("recipes");
    expect(movedSecond?.category).toBe("recipes");
    expect(movedFirst?.updatedAt).toBe("2026-10-22T11:00:00.000Z");
    // The synced page is now waiting to be uploaded again.
    expect(movedFirst?.sync).toEqual({ status: "pending", serverId: "s1" });
    // The never-synced page keeps its `local` state after the move.
    expect(movedSecond?.sync).toEqual({ status: "local" });
    // The unrelated page was left alone: still in `lyrics`, same timestamps.
    expect((await getPage(keeper.id))?.category).toBe("lyrics");
    expect((await getPage(keeper.id))?.updatedAt).toBe("2026-10-22T10:00:00.000Z");
  });

  it("keeps the category and already moved pages when a write fails partway", async () => {
    const category = await addCategory("Weekend cooking");
    // Two pages, saved at different times so the processing order inside
    // `deleteCategory` is deterministic (`getPages` is newest first): the
    // 11:00 page is moved before the 10:00 page.
    const older = (
      await savePage(makeInput({ category: category.id, url: "https://example.com/older" }))
    ).page;
    vi.setSystemTime(new Date("2026-10-22T11:00:00.000Z"));
    const newer = (
      await savePage(makeInput({ category: category.id, url: "https://example.com/newer" }))
    ).page;

    // Fail only the *second* page write (the first move succeeded, the second
    // throws) to prove that the deletion stops without removing the
    // definition. We wrap the real `set` so the first write is a real one.
    const realSet = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
    let writeCount = 0;
    const setSpy = vi
      .spyOn(fakeBrowser.storage.local, "set")
      .mockImplementation((...args: Parameters<typeof realSet>) => {
        writeCount += 1;
        return writeCount === 2 ? Promise.reject(new Error("write failed")) : realSet(...args);
      });

    const operation = deleteCategory(category.id, "recipes");
    // The raw browser error is translated like every other write failure.
    await expect(operation).rejects.toBeInstanceOf(StorageError);
    await expect(operation).rejects.toThrow(/could not save the page/i);

    setSpy.mockRestore();

    // The definition survived, so a retry can finish the deletion…
    expect((await getCategories()).some((entry) => entry.id === category.id)).toBe(true);
    // …the newer page was already moved…
    expect((await getPage(newer.id))?.category).toBe("recipes");
    // …and the older page is still in the category, waiting for the retry.
    expect((await getPage(older.id))?.category).toBe(category.id);

    // Retrying with a working storage completes the deletion.
    await deleteCategory(category.id, "recipes");
    expect((await getPage(older.id))?.category).toBe("recipes");
    expect((await getCategories()).some((entry) => entry.id === category.id)).toBe(false);
  });

  it("defaults the target category to `other`", async () => {
    const category = await addCategory("Weekend cooking");
    const { page } = await savePage(makeInput({ category: category.id }));

    await deleteCategory(category.id);

    expect((await getPage(page.id))?.category).toBe("other");
  });

  it("rejects built-in categories", async () => {
    await expect(deleteCategory("recipes")).rejects.toThrow(/built-in/i);
  });

  it("rejects unknown categories and unknown targets", async () => {
    await expect(deleteCategory("custom:does-not-exist")).rejects.toThrow(/no longer exists/i);

    const category = await addCategory("Weekend cooking");
    await expect(deleteCategory(category.id, "music" as never)).rejects.toThrow(
      /unknown category/i,
    );
    // The failed delete must not have removed the definition.
    expect((await getCategories()).some((entry) => entry.id === category.id)).toBe(true);
  });

  it("refuses the deleted category itself as the move target", async () => {
    const category = await addCategory("Weekend cooking");

    await expect(deleteCategory(category.id, category.id)).rejects.toThrow(
      /cannot stay in the category/i,
    );
    expect((await getCategories()).some((entry) => entry.id === category.id)).toBe(true);
  });
});

describe("sync state", () => {
  /** Mark a page as synced, as a finished upload would. */
  async function markSynced(id: string): Promise<void> {
    const page = await getPage(id);
    await setSyncState(id, { status: "synced", serverId: "s1", syncedAt: "x" }, page!.updatedAt);
  }

  it("marks a synced page as pending after an edit", async () => {
    const { page } = await savePage(makeInput());
    await markSynced(page.id);

    await updatePage(page.id, { tags: ["new"] });

    expect((await getPage(page.id))?.sync).toEqual({ status: "pending", serverId: "s1" });
  });

  it("marks a synced page as pending when it is saved again", async () => {
    const { page } = await savePage(makeInput());
    await markSynced(page.id);

    await savePage(makeInput({ title: "Changed title" }));

    expect((await getPage(page.id))?.sync).toEqual({ status: "pending", serverId: "s1" });
  });

  it("leaves never-synced pages local after an edit", async () => {
    const { page } = await savePage(makeInput());

    await updatePage(page.id, { note: "x" });

    expect((await getPage(page.id))?.sync).toEqual({ status: "local" });
  });

  it("refuses a sync result for an outdated version", async () => {
    const { page } = await savePage(makeInput());

    const stored = await setSyncState(
      page.id,
      { status: "synced", serverId: "s1", syncedAt: "x" },
      "2000-01-01T00:00:00.000Z",
    );

    expect(stored).toBe(false);
    expect((await getPage(page.id))?.sync.status).toBe("local");
  });

  it("resets all pages to local in one go", async () => {
    const first = (await savePage(makeInput())).page;
    const second = (await savePage(makeInput({ url: "https://example.com/other" }))).page;
    await markSynced(first.id);
    await setSyncState(second.id, { status: "error", message: "x" }, second.updatedAt);

    await resetSyncStates();

    expect((await getPages()).map((page) => page.sync.status)).toEqual(["local", "local"]);
    expect(needsSync(first)).toBe(true);
  });

  it("gives every change a later updatedAt, even within one millisecond", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-27T10:00:00.000Z") });
    try {
      const { page } = await savePage(makeInput());
      const first = await updatePage(page.id, { note: "one" });
      const second = await updatePage(page.id, { note: "two" });

      expect(first!.updatedAt > page.updatedAt).toBe(true);
      expect(second!.updatedAt > first!.updatedAt).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
