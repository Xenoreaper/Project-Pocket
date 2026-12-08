/**
 * Server status and sync button at the top of the popup.
 *
 * Not connected: "Local only." and a button that opens the settings page. The
 * login itself happens there, not here: the popup closes as soon as the browser
 * shows a permission prompt or a login window.
 *
 * Connected: who is logged in, how many pages wait for a sync, and "Sync now".
 * The sync itself runs in the background worker (`lib/sync.ts`), so closing the
 * popup does not stop it.
 */
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import type { ServerConnection } from "../../lib/connection";
import { getAutoSync } from "../../lib/auto-sync";
import { describeSync, requestSync } from "../../lib/sync";

/** Props from `App`, which loads the connection together with the pages. */
interface ConnectionStatusProps {
  /** `null` when not connected. */
  connection: ServerConnection | null;
  /** Pages that the next sync would upload. */
  unsyncedCount: number;
}

/** Open the extension's settings page in a tab. */
function openSettings(): void {
  void browser.runtime.openOptionsPage();
}

/** Render the status line and, when connected, the sync controls. */
export default function ConnectionStatus({ connection, unsyncedCount }: ConnectionStatusProps) {
  const [syncing, setSyncing] = useState(false);
  const [autoSync, setAutoSync] = useState(false);
  const [result, setResult] = useState<{ text: string; failed: boolean } | null>(null);

  // Read the setting for the small "Auto sync is on" hint.
  useEffect(() => {
    void getAutoSync().then(setAutoSync, () => undefined);
  }, []);

  /** Ask the background worker to sync and show its summary. */
  async function handleSync(): Promise<void> {
    setSyncing(true);
    setResult(null);
    try {
      const summary = await requestSync();
      setResult({
        text: describeSync(summary),
        failed: Boolean(summary.error) || summary.failed > 0,
      });
    } catch {
      setResult({ text: "The sync could not be started. Please try again.", failed: true });
    } finally {
      setSyncing(false);
    }
  }

  if (!connection) {
    return (
      <p className="connection-status" aria-label="Server connection">
        <span className="muted">Local only.</span>{" "}
        <button type="button" className="link-button" onClick={openSettings}>
          Connect to a server
        </button>
      </p>
    );
  }

  return (
    <div className="connection-status" aria-label="Server connection">
      <p>
        <span className="success">●</span> Connected as{" "}
        <strong>{connection.user.displayName}</strong> · {new URL(connection.serverUrl).host}{" "}
        <button type="button" className="link-button" onClick={openSettings}>
          Settings
        </button>
      </p>
      <p className="sync-row">
        <button type="button" onClick={() => void handleSync()} disabled={syncing}>
          {syncing ? "Syncing…" : "Sync now"}
        </button>{" "}
        <span className="muted">
          {unsyncedCount === 0
            ? "Everything is synced."
            : `${unsyncedCount} ${unsyncedCount === 1 ? "page" : "pages"} to sync`}
        </span>
      </p>
      {autoSync && <p className="muted">Auto sync is on.</p>}
      {result && (
        <p className={result.failed ? "error" : "success"} role="status">
          {result.text}
        </p>
      )}
    </div>
  );
}
