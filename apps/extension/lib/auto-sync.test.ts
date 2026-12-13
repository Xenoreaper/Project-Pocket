/**
 * Tests for automatic sync (`lib/auto-sync.ts`).
 *
 * Storage and alarms live in WXT's in-memory fake browser. `runSync` is a
 * `vi.fn()` that plays the sync (the real upload is covered by `sync.test.ts`),
 * and fake timers make the debounce instant.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { CONNECTION_KEY, type ServerConnection } from "./connection";
import {
  AUTO_SYNC_ALARM,
  AUTO_SYNC_DELAY_MS,
  AUTO_SYNC_PERIOD_MINUTES,
  autoSyncNow,
  ensureAutoSyncAlarm,
  getAutoSync,
  handleAlarm,
  handleStorageChange,
  setAutoSync,
  type AutoSyncDeps,
} from "./auto-sync";
import { savePageFromMenu } from "./save-flow";
import {
  deletePage,
  getPages,
  getTombstones,
  removeTombstone,
  savePage,
  setSyncState,
  updatePage,
} from "./storage";
import type { SyncSummary } from "./sync";

const CLEAN: SyncSummary = { synced: 1, failed: 0, deleted: 0, remaining: 0 };

/** Store a connection, like a finished login. */
async function connect(): Promise<void> {
  const connection: ServerConnection = {
    serverUrl: "https://pocket.example.org",
    provider: "local",
    user: { id: "u1", displayName: "anna" },
    auth: { kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" },
    connectedAt: "2026-11-27T09:00:00Z",
  };
  await fakeBrowser.storage.local.set({ [CONNECTION_KEY]: connection });
}

/** Save one page through the real storage layer. */
async function seedPage(url: string) {
  return (
    await savePage({
      url,
      title: `Page ${url}`,
      category: "recipes",
      snapshot: { jsonLd: [], text: "Text", capturedAt: "2026-11-27T09:00:00Z", truncated: false },
    })
  ).page;
}

/** A fake `runSync` that marks every page synced, like a successful run. */
function fakeDeps(summary: SyncSummary = CLEAN) {
  const run = vi.fn(async () => {
    // Sending the deletions: a real run removes each tombstone after the server's answer.
    for (const tombstone of await getTombstones()) {
      await removeTombstone(tombstone.id);
    }
    for (const page of await getPages()) {
      await setSyncState(
        page.id,
        { status: "synced", serverId: "s", syncedAt: "2026-12-08T10:00:00Z" },
        page.updatedAt,
      );
    }
    return summary;
  });
  return { run, deps: { runSync: run } as AutoSyncDeps };
}

/** Let the debounce elapse and the sync that follows finish. */
async function elapse(): Promise<void> {
  await vi.advanceTimersByTimeAsync(AUTO_SYNC_DELAY_MS + 100);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the setting", () => {
  it("is on by default and can be switched off and on", async () => {
    /** Nothing stored means on, so a fresh install syncs once connected. */
    expect(await getAutoSync()).toBe(true);
    await setAutoSync(false);
    expect(await getAutoSync()).toBe(false);
    await setAutoSync(true);
    expect(await getAutoSync()).toBe(true);
  });
});

describe("autoSyncNow", () => {
  it("syncs when the setting is on, a server is connected and a page waits", async () => {
    /** The normal case. */
    await connect();
    await seedPage("https://example.org/a");
    const { run, deps } = fakeDeps();

    expect(await autoSyncNow(deps)).toEqual(CLEAN);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the setting is off", async () => {
    /** The user opted out. */
    await connect();
    await setAutoSync(false);
    await seedPage("https://example.org/a");
    const { run, deps } = fakeDeps();

    expect(await autoSyncNow(deps)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  it("does nothing without a connection", async () => {
    /** Offline or logged out: nothing is attempted, the page stays local. */
    await seedPage("https://example.org/a");
    const { run, deps } = fakeDeps();

    expect(await autoSyncNow(deps)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    expect((await getPages())[0]?.sync.status).toBe("local");
  });

  it("does nothing when every page is already synced", async () => {
    /** The timer must not hit the server for nothing. */
    await connect();
    const page = await seedPage("https://example.org/a");
    await setSyncState(page.id, { status: "synced", serverId: "s", syncedAt: "x" }, page.updatedAt);
    const { run, deps } = fakeDeps();

    await autoSyncNow(deps);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs again when a page was saved during the run", async () => {
    /** `runSync` cannot include a page saved mid-run, so a second round picks it up. */
    await connect();
    await seedPage("https://example.org/a");
    let calls = 0;
    const run = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        await seedPage("https://example.org/late"); // saved while the first run is busy
        return CLEAN;
      }
      for (const page of await getPages()) {
        await setSyncState(
          page.id,
          { status: "synced", serverId: "s", syncedAt: "x" },
          page.updatedAt,
        );
      }
      return CLEAN;
    });

    await autoSyncNow({ runSync: run });
    expect(run).toHaveBeenCalledTimes(2);
    expect((await getPages()).every((page) => page.sync.status === "synced")).toBe(true);
  });

  it("stops after a failed run instead of retrying in a loop", async () => {
    /** A broken server must not be hammered; the next timer tick retries. */
    await connect();
    await seedPage("https://example.org/a");
    const run = vi.fn(async (): Promise<SyncSummary> => ({
      synced: 0,
      failed: 0,
      deleted: 0,
      remaining: 1,
      error: "The server could not be reached. Try again later.",
    }));

    await autoSyncNow({ runSync: run });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("never throws, even if the sync itself throws", async () => {
    /** A bug or crash in the sync must not become an unhandled rejection. */
    await connect();
    await seedPage("https://example.org/a");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = vi.fn(async (): Promise<SyncSummary> => {
      throw new Error("boom");
    });

    await expect(autoSyncNow({ runSync: run })).resolves.toBeUndefined();
  });
});

describe("trigger after a save or edit", () => {
  /** Wire the storage listener to the fake `runSync`, as `background.ts` does. */
  function listen(deps: AutoSyncDeps): void {
    fakeBrowser.storage.onChanged.addListener((changes, area) =>
      handleStorageChange(changes, area, deps),
    );
  }

  it("a saved page starts exactly one sync after the debounce", async () => {
    /** Saving while connected uploads without clicking "Sync now". */
    await connect();
    const { run, deps } = fakeDeps();
    listen(deps);

    await seedPage("https://example.org/a");
    expect(run).not.toHaveBeenCalled(); // nothing yet: the debounce is still counting
    await elapse();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("saving five pages quickly gives one sync run", async () => {
    /** The debounce coalesces a burst of saves. */
    await connect();
    const { run, deps } = fakeDeps();
    listen(deps);

    for (let i = 0; i < 5; i += 1) {
      await seedPage(`https://example.org/${i}`);
      await vi.advanceTimersByTimeAsync(500);
    }
    await elapse();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("an edit of a synced page (it becomes pending) starts a sync", async () => {
    /** The popup edit path: `updatePage` marks a synced page pending. */
    await connect();
    const page = await seedPage("https://example.org/a");
    await setSyncState(page.id, { status: "synced", serverId: "s", syncedAt: "x" }, page.updatedAt);
    const { run, deps } = fakeDeps();
    listen(deps);

    await updatePage(page.id, { tags: ["quick"] });
    await elapse();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("deleting a synced page starts a sync (to delete it on the server)", async () => {
    /** The page key disappears, but the new tombstone is what asks for a sync. */
    await connect();
    const page = await seedPage("https://example.org/a");
    await setSyncState(page.id, { status: "synced", serverId: "s", syncedAt: "x" }, page.updatedAt);
    const { run, deps } = fakeDeps();
    listen(deps);

    await deletePage(page.id);
    await elapse();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("deleting a page that was never synced starts no sync", async () => {
    /** Nothing to tell the server, so nothing to do. */
    await connect();
    const page = await seedPage("https://example.org/a");
    const { run, deps } = fakeDeps();
    listen(deps);

    await deletePage(page.id);
    await elapse();
    expect(run).not.toHaveBeenCalled();
  });

  it("autoSyncNow runs when only a tombstone waits", async () => {
    /** No unsynced page, but a deletion is pending (the 15-minute timer case). */
    await connect();
    const page = await seedPage("https://example.org/a");
    await setSyncState(page.id, { status: "synced", serverId: "s", syncedAt: "x" }, page.updatedAt);
    await deletePage(page.id);
    const { run, deps } = fakeDeps();

    await autoSyncNow(deps);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("the sync's own state writes do not trigger another sync", async () => {
    /** Marking a page synced or failed keeps `updatedAt`; otherwise this would loop. */
    await connect();
    const page = await seedPage("https://example.org/a");
    const { run, deps } = fakeDeps();
    listen(deps);

    await setSyncState(page.id, { status: "error", message: "too large" }, page.updatedAt);
    await setSyncState(page.id, { status: "synced", serverId: "s", syncedAt: "x" }, page.updatedAt);
    await elapse();
    expect(run).not.toHaveBeenCalled();
  });

  it("a new login syncs pages that were saved while logged out", async () => {
    /** Otherwise they would wait for the next save or the 15-minute timer. */
    await seedPage("https://example.org/a");
    const { run, deps } = fakeDeps();
    listen(deps);

    await connect();
    await elapse();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("ignores changes outside the pages and in other storage areas", async () => {
    /** Categories, the connection and `sync` storage are not saved pages. */
    const { run, deps } = fakeDeps();
    handleStorageChange({ [CONNECTION_KEY]: { newValue: {} } }, "local", deps);
    handleStorageChange(
      { "pocket:v1:page:x": { newValue: { updatedAt: "1", sync: { status: "local" } } } },
      "sync",
      deps,
    );
    await elapse();
    expect(run).not.toHaveBeenCalled();
  });

  it("without a connection a save still succeeds and nothing is uploaded", async () => {
    /** Local first: offline or logged out, the save works and no sync is tried. */
    const { run, deps } = fakeDeps();
    listen(deps);

    const page = await seedPage("https://example.org/a");
    await elapse();
    expect(run).not.toHaveBeenCalled();
    expect((await getPages()).map((p) => p.id)).toEqual([page.id]);
  });

  it("the context-menu save succeeds even when the sync fails", async () => {
    /** The save flow resolves with the saved page; the failing sync only affects sync state. */
    await connect();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = vi.fn(async (): Promise<SyncSummary> => {
      throw new Error("offline");
    });
    listen({ runSync: run });

    const result = await savePageFromMenu("recipes", 1, {
      capturePage: async () => ({
        url: "https://example.org/menu",
        title: "From menu",
        snapshot: { jsonLd: [], text: "T", capturedAt: "2026-12-08T09:00:00Z", truncated: false },
      }),
      savePage,
      showBadge: async () => undefined,
    });
    await elapse();

    expect(result?.created).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await getPages()).toHaveLength(1);
  });
});

describe("the timer", () => {
  it("creates one repeating alarm and keeps an existing one", async () => {
    /** Re-creating on every worker start would reset the countdown. */
    await ensureAutoSyncAlarm();
    const first = await fakeBrowser.alarms.get(AUTO_SYNC_ALARM);
    expect(first?.periodInMinutes).toBe(AUTO_SYNC_PERIOD_MINUTES);

    const createSpy = vi.spyOn(fakeBrowser.alarms, "create");
    await ensureAutoSyncAlarm();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("the alarm syncs pending pages when connected", async () => {
    /** The periodic retry. */
    await connect();
    await seedPage("https://example.org/a");
    const { run, deps } = fakeDeps();

    handleAlarm({ name: AUTO_SYNC_ALARM }, deps);
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("the alarm does nothing when logged out, switched off or for another alarm", async () => {
    /** The three reasons to stay quiet. */
    await seedPage("https://example.org/a");
    const { run, deps } = fakeDeps();

    handleAlarm({ name: AUTO_SYNC_ALARM }, deps); // not connected
    await vi.advanceTimersByTimeAsync(10); // let that attempt finish before connecting
    await connect();
    await setAutoSync(false);
    handleAlarm({ name: AUTO_SYNC_ALARM }, deps); // switched off
    await vi.advanceTimersByTimeAsync(10);
    await setAutoSync(true);
    handleAlarm({ name: "something-else" }, deps); // not ours
    await vi.advanceTimersByTimeAsync(10);
    expect(run).not.toHaveBeenCalled();
  });
});
