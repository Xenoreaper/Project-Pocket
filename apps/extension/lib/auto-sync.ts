/**
 * Automatic sync: start `runSync()` by itself, without the user clicking "Sync now".
 *
 * Two triggers feed the same function:
 * 1. A page was saved, edited or deleted (a short debounce collects several changes into one run).
 * 2. A timer (`browser.alarms`) fires every 15 minutes and retries what is still pending.
 *
 * Local first stays intact: saving never waits for a sync. The triggers only
 * *schedule* work and swallow every error, so a failing sync (offline, server
 * down, login expired) cannot make a save fail. Failures remain visible where
 * they already are: the card's sync state in the popup.
 *
 * An automatic sync never shows a login prompt or opens a window. If the login
 * has expired, `runSync()` stops with an error summary and the popup tells the
 * user to log in again.
 */
import { browser } from "wxt/browser";
import { CONNECTION_KEY, getConnection } from "./connection";
import { DELETED_KEY_PREFIX, PAGE_KEY_PREFIX, getPages, getTombstones, needsSync } from "./storage";
import { runSync, type SyncSummary } from "./sync";

/** Storage key of the "Sync automatically" setting (a boolean). */
export const AUTO_SYNC_KEY = "pocket:v1:settings:autoSync";

/** Name of the repeating alarm. */
export const AUTO_SYNC_ALARM = "pocket:auto-sync";

/** How often the timer retries pending pages. */
export const AUTO_SYNC_PERIOD_MINUTES = 15;

/** How long to wait after the last change before syncing, so a burst is one run. */
export const AUTO_SYNC_DELAY_MS = 3_000;

/** Upper limit of back-to-back runs for pages changed during a run. */
const MAX_ROUNDS = 3;

/**
 * Is automatic sync on?
 *
 * The default is **on** (nothing stored yet): the team asked for it, and it
 * only ever acts when a server is connected, so a purely local user is not
 * affected. A user who does not want it switches it off on the options page.
 */
export async function getAutoSync(): Promise<boolean> {
  const stored = await browser.storage.local.get(AUTO_SYNC_KEY);
  return stored[AUTO_SYNC_KEY] !== false;
}

/** Store the setting. */
export async function setAutoSync(enabled: boolean): Promise<void> {
  await browser.storage.local.set({ [AUTO_SYNC_KEY]: enabled });
}

/** Replaceable parts, so tests do not need a server. */
export interface AutoSyncDeps {
  runSync: () => Promise<SyncSummary>;
}

const defaultAutoSyncDeps: AutoSyncDeps = { runSync };

/**
 * Sync now if the setting is on, a server is connected and something waits.
 *
 * Never throws. Runs `runSync()` again (at most `MAX_ROUNDS` times) while a
 * run ended cleanly but pages are still unsynced: those were saved or edited
 * during the run, which `runSync` could not include. A failure (`error` or a
 * refused page) ends the loop, so a broken server is not hammered.
 *
 * @returns the last summary, or `undefined` if nothing was attempted
 */
export async function autoSyncNow(
  deps: AutoSyncDeps = defaultAutoSyncDeps,
): Promise<SyncSummary | undefined> {
  try {
    if (!(await getAutoSync()) || !(await getConnection())) {
      return undefined;
    }
    let summary: SyncSummary | undefined;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      // Pages to upload or deleted pages whose server copy still exists.
      if (!(await getPages()).some(needsSync) && (await getTombstones()).length === 0) {
        break;
      }
      summary = await deps.runSync();
      if (summary.error || summary.failed > 0) {
        break;
      }
    }
    return summary;
  } catch (error) {
    console.warn("[Project Pocket] Automatic sync failed.", error);
    return undefined;
  }
}

/** The pending debounce timer, if any. */
let debounceTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Ask for an automatic sync soon. Calling it again restarts the countdown, so
 * saving five pages in a row gives one run, not five. Returns immediately.
 *
 * If the worker is suspended before the timer fires, nothing is lost: the
 * pages stay unsynced and the 15-minute alarm picks them up.
 */
export function scheduleAutoSync(
  deps: AutoSyncDeps = defaultAutoSyncDeps,
  delayMs: number = AUTO_SYNC_DELAY_MS,
): void {
  if (debounceTimer !== undefined) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    void autoSyncNow(deps);
  }, delayMs);
}

/** The slice of a storage change we look at. */
type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

/** `updatedAt` and sync status of a stored value, if it looks like a page. */
function pageInfo(value: unknown): { updatedAt?: unknown; status?: unknown } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const page = value as { updatedAt?: unknown; sync?: { status?: unknown } };
  return { updatedAt: page.updatedAt, status: page.sync?.status };
}

/**
 * Storage listener: did the user save or edit a page that now needs a sync?
 *
 * Watching storage covers every writer with one rule: the context-menu save
 * (background) and edits made in the popup. A change counts only if the page's
 * `updatedAt` moved and the page is not synced. The sync's own writes (state
 * `synced` or `error`) keep `updatedAt`, so they cannot trigger a loop.
 *
 * @param changes the browser's change record (key to old/new value)
 * @param areaName which storage area changed; only "local" matters
 * @param deps replaceable `runSync`, for tests
 */
export function handleStorageChange(
  changes: StorageChanges,
  areaName: string,
  deps: AutoSyncDeps = defaultAutoSyncDeps,
): void {
  if (areaName !== "local") return;
  // A login just finished: pages saved while logged out can go up now.
  const loggedIn = CONNECTION_KEY in changes && changes[CONNECTION_KEY]?.newValue !== undefined;
  const edited = Object.entries(changes).some(([key, change]) => {
    if (!key.startsWith(PAGE_KEY_PREFIX)) return false;
    const next = pageInfo(change.newValue);
    return (
      next !== undefined &&
      next.status !== "synced" &&
      next.updatedAt !== pageInfo(change.oldValue)?.updatedAt
    );
  });
  // A synced page was deleted: its tombstone is new and the server copy must go too (#19).
  const deleted = Object.entries(changes).some(
    ([key, change]) => key.startsWith(DELETED_KEY_PREFIX) && change.newValue !== undefined,
  );
  if (edited || loggedIn || deleted) {
    scheduleAutoSync(deps);
  }
}

/** Alarm listener: the timer fired. Ignores other alarms of the extension. */
export function handleAlarm(
  alarm: { name: string },
  deps: AutoSyncDeps = defaultAutoSyncDeps,
): void {
  if (alarm.name === AUTO_SYNC_ALARM) {
    void autoSyncNow(deps);
  }
}

/**
 * Make sure the repeating alarm exists. Alarms survive worker restarts, so an
 * existing one is kept (re-creating it on every wake-up would restart its
 * countdown, and it might never fire).
 */
export async function ensureAutoSyncAlarm(): Promise<void> {
  try {
    if (!(await browser.alarms.get(AUTO_SYNC_ALARM))) {
      await browser.alarms.create(AUTO_SYNC_ALARM, {
        periodInMinutes: AUTO_SYNC_PERIOD_MINUTES,
        delayInMinutes: AUTO_SYNC_PERIOD_MINUTES,
      });
    }
  } catch (error) {
    console.warn("[Project Pocket] Could not set up the sync timer.", error);
  }
}
