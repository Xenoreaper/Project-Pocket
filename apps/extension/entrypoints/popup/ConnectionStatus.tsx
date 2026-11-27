/**
 * A one-line server status at the top of the popup.
 *
 * Shows "Connected as …" or a button that opens the settings page. The login
 * itself happens on the settings page, not here: the popup closes as soon as
 * the browser shows a permission prompt or a login window.
 */
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import { CONNECTION_KEY, getConnection, type ServerConnection } from "../../lib/connection";

/** Open the extension's settings page in a tab. */
function openSettings(): void {
  void browser.runtime.openOptionsPage();
}

/** Render the status line. */
export default function ConnectionStatus() {
  // `undefined` while loading, `null` when not connected.
  const [connection, setConnection] = useState<ServerConnection | null | undefined>(undefined);

  // Read the connection on mount and follow changes made on the settings page.
  useEffect(() => {
    const load = async () => {
      try {
        setConnection((await getConnection()) ?? null);
      } catch {
        // If storage fails, the page list shows the error banner; the status
        // line just stays hidden instead of crashing the popup.
        setConnection(undefined);
      }
    };
    void load();
    const onChanged: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes) => {
      if (CONNECTION_KEY in changes) void load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, []);

  if (connection === undefined) {
    return null;
  }

  return (
    <p className="connection-status" aria-label="Server connection">
      {connection ? (
        <>
          <span className="success">●</span> Connected as{" "}
          <strong>{connection.user.displayName}</strong> · {new URL(connection.serverUrl).host}{" "}
          <button type="button" className="link-button" onClick={openSettings}>
            Settings
          </button>
        </>
      ) : (
        <>
          <span className="muted">Local only.</span>{" "}
          <button type="button" className="link-button" onClick={openSettings}>
            Connect to a server
          </button>
        </>
      )}
    </p>
  );
}
