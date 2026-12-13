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
 *
 * Deletions go first (issue #19): for every tombstone (a synced page the user
 * deleted) the sync sends `DELETE /api/items/{id}`. They run before the uploads
 * on purpose: if the user deleted a page and saved the same URL again, the
 * server item with that URL must be deleted BEFORE the new page is uploaded,
 * otherwise the upload would merge into the old item and a later delete would
 * remove the fresh copy.
 */
import { getCategoryLabel } from "@project-pocket/shared";
import {
  API_ROUTES,
  apiErrorMessage,
  isSyncedItem,
  itemRoute,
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
import {
  getCategories,
  getPages,
  getTombstones,
  needsSync,
  removeTombstone,
  setSyncState,
} from "./storage";

/** Message the popup sends to start a sync. */
export const SYNC_MESSAGE = "pocket:sync";

/** Outcome of one sync run, shown in the popup. */
export interface SyncSummary {
  /** Pages uploaded successfully in this run. */
  synced: number;
  /** Pages the server refused (too large, invalid); marked `error`. Also counts refused deletions. */
  failed: number;
  /** Deleted pages whose server copy was removed in this run (or was already gone). */
  deleted: number;
  /** Pages and deletions still waiting for a sync after this run. */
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
  if (summary.deleted > 0) parts.push(`${summary.deleted} deleted on the server`);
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

/** Count the pages to upload plus the deletions still to send. */
async function countRemaining(): Promise<number> {
  return (await getPages()).filter(needsSync).length + (await getTombstones()).length;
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
  let deleted = 0;
  const stop = async (error: string): Promise<SyncSummary> => ({
    synced,
    failed,
    deleted,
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

    // Step 1: send the deletions (see the header comment for why they come first).
    for (const tombstone of await getTombstones()) {
      const { token } = await getAccessToken(deps);

      let response: Response;
      try {
        response = await deps.fetch(`${connection.serverUrl}${itemRoute(tombstone.serverId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Offline: the tombstone stays and the next sync tries again.
        return await stop("The server could not be reached. Try again later.");
      }

      // 204 = deleted. 404 = already gone (deleted in the web app, or by an
      // earlier run whose answer we never saw): the goal is reached either way.
      // Any 2xx counts (the server sends 204; a proxy might rewrite it).
      if (response.ok || response.status === 404) {
        await removeTombstone(tombstone.id);
        deleted += 1;
        continue;
      }
      if (response.status === 401) {
        await clearConnection();
        return await stop("The login is no longer valid. Please log in again.");
      }
      if (response.status >= 500) {
        return await stop(`The server had a problem (HTTP ${response.status}). Try again later.`);
      }
      // Another 4xx (for example a proxy or an old server that refuses DELETE):
      // keep the tombstone, count it, and do not block the uploads below.
      failed += 1;
    }

    // Step 2: upload the pages that are not synced yet.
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
    return { synced, failed, deleted, remaining: await countRemaining() };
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
