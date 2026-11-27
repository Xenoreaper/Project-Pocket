/**
 * Upload saved pages to the connected Pocket server ("sync").
 *
 * Sync is an explicit action: the user clicks "Sync now" in the popup. The
 * popup sends a message to the background worker, which runs `runSync()`, so
 * the sync continues when the popup closes (see `entrypoints/background.ts`).
 *
 * Pages are uploaded one by one with `POST /api/items`, and each successful
 * page is marked `synced` at once. If the sync stops halfway (offline, browser
 * closed), nothing is lost: the next sync continues with the remaining pages.
 * The server merges pages by URL, so uploading one twice is harmless.
 */
import { getCategoryLabel } from "@project-pocket/shared";
import {
  API_ROUTES,
  apiErrorMessage,
  isSyncedItem,
  toSyncPayload,
} from "@project-pocket/shared/api";
import { browser } from "wxt/browser";
import {
  clearConnection,
  defaultDeps as defaultConnectionDeps,
  getAccessToken,
  getConnection,
  originPattern,
  type ConnectionDeps,
} from "./connection";
import { getCategories, getPages, needsSync, setSyncState } from "./storage";

/** Message the popup sends to start a sync. */
export const SYNC_MESSAGE = "pocket:sync";

/** Outcome of one sync run, shown in the popup. */
export interface SyncSummary {
  /** Pages uploaded successfully in this run. */
  synced: number;
  /** Pages the server refused (too large, invalid); marked `error`. */
  failed: number;
  /** Pages still waiting for a sync after this run. */
  remaining: number;
  /** Why the run stopped early, if it did (offline, login expired, …). */
  error?: string;
}

/** Network, clock and permission check; production uses the real ones. */
export interface SyncDeps extends ConnectionDeps {
  /** Whether the extension still has access to the server's address. */
  hasAccess: (serverUrl: string) => Promise<boolean>;
}

/** Real dependencies. */
export const defaultSyncDeps: SyncDeps = {
  ...defaultConnectionDeps,
  // The user can revoke the host permission in the browser settings at any time.
  hasAccess: (serverUrl) => browser.permissions.contains({ origins: [originPattern(serverUrl)] }),
};

/** Turn a sync summary into one short sentence. */
export function describeSync(summary: SyncSummary): string {
  const parts = [`${summary.synced} synced`];
  if (summary.failed > 0) parts.push(`${summary.failed} failed`);
  if (summary.remaining > 0) parts.push(`${summary.remaining} still to sync`);
  const counts = parts.join(", ");
  return summary.error ? `${summary.error} (${counts})` : `Done: ${counts}.`;
}

/** Is this the message that asks for a sync? Messages are untrusted input. */
export function isSyncRequest(message: unknown): boolean {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === SYNC_MESSAGE
  );
}

/** Count the pages that still need a sync. */
async function countRemaining(): Promise<number> {
  return (await getPages()).filter(needsSync).length;
}

/**
 * Upload every page that is not synced yet.
 *
 * Never throws: every problem ends up in the returned summary, because the
 * caller is a message listener that can only pass back a value.
 *
 * @param deps network, clock and permission check (tests pass fakes)
 * @returns what happened, for the popup to show
 */
export async function syncPages(deps: SyncDeps = defaultSyncDeps): Promise<SyncSummary> {
  let synced = 0;
  let failed = 0;
  const stop = async (error: string): Promise<SyncSummary> => ({
    synced,
    failed,
    remaining: await countRemaining(),
    error,
  });

  try {
    const connection = await getConnection();
    if (!connection) {
      return await stop("Not connected to a server.");
    }
    if (!(await deps.hasAccess(connection.serverUrl))) {
      return await stop("The extension has no access to the server anymore. Connect again.");
    }

    const categories = await getCategories();
    const pages = (await getPages()).filter(needsSync);

    for (const page of pages) {
      // Asked for every page: a Keycloak token may expire during a long sync
      // and is renewed here when needed.
      const { token } = await getAccessToken(deps);

      let response: Response;
      try {
        response = await deps.fetch(`${connection.serverUrl}${API_ROUTES.items}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify(toSyncPayload(page, getCategoryLabel(page.category, categories))),
        });
      } catch {
        return await stop("The server could not be reached. Try again later.");
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }

      if (response.ok && isSyncedItem(body)) {
        // Stored only if the page did not change during the upload.
        if (
          await setSyncState(
            page.id,
            { status: "synced", serverId: body.id, syncedAt: body.syncedAt },
            page.updatedAt,
          )
        ) {
          synced += 1;
        }
        continue;
      }
      if (response.status === 401) {
        // The server no longer accepts the login (revoked or expired).
        await clearConnection();
        return await stop("The login is no longer valid. Please log in again.");
      }
      if (response.status >= 500 || response.ok) {
        // A server fault, or an answer we cannot read: the same request would fail again.
        return await stop(`The server had a problem (HTTP ${response.status}). Try again later.`);
      }
      // 4xx: this page is the problem (too large, invalid). Mark it and go on.
      await setSyncState(
        page.id,
        { status: "error", message: apiErrorMessage(response.status, body) },
        page.updatedAt,
      );
      failed += 1;
    }
    return { synced, failed, remaining: await countRemaining() };
  } catch (error) {
    return await stop(
      error instanceof Error ? error.message : "The sync failed. Please try again.",
    );
  }
}

/** The run in progress, if any; shared by all callers. */
let running: Promise<SyncSummary> | null = null;

/**
 * Start a sync, or join the one already running.
 *
 * Two clicks in quick succession must not upload the same pages twice in
 * parallel, so a second call gets the first call's result.
 */
export function runSync(deps: SyncDeps = defaultSyncDeps): Promise<SyncSummary> {
  running ??= syncPages(deps).finally(() => {
    running = null;
  });
  return running;
}

/**
 * Ask the background worker to sync (called by the popup).
 *
 * @returns the worker's summary
 */
export async function requestSync(): Promise<SyncSummary> {
  return (await browser.runtime.sendMessage({ type: SYNC_MESSAGE })) as SyncSummary;
}
