/**
 * Settings page: connect the extension to a Pocket server.
 *
 * Flow:
 * 1. The user enters the server address. The browser asks for permission to
 *    reach exactly that address, then the page asks the server which login it
 *    offers (`GET /api/auth/config`).
 * 2. Depending on the answer, the page shows a username/password form (local
 *    accounts, LDAP) and/or a "Log in with Keycloak" button.
 * 3. After a login it shows "Connected as …" and a logout button.
 *
 * All network and storage work happens in `lib/connection.ts`; this component
 * only holds form state and shows results.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { CategoryDefinition, CategoryId } from "@project-pocket/shared";
import type { AuthConfig } from "@project-pocket/shared/api";
import { browser } from "wxt/browser";
import { getAutoSync, setAutoSync } from "../../lib/auto-sync";
import { getCategories } from "../../lib/storage";
import { applyImport, exportPocket, previewImport, type ImportPlan } from "../../lib/backup";
import {
  DEFAULT_QUICK_SAVE_CATEGORY,
  getQuickSaveCategory,
  getQuickSaveShortcut,
  setQuickSaveCategory,
} from "../../lib/quick-save";
import StorageHealth from "./StorageHealth";
import { extensionOrigin } from "../../lib/keycloak";
import {
  CONNECTION_KEY,
  disconnect,
  fetchAuthConfig,
  getConnection,
  isUnencrypted,
  loginWithKeycloakAccount,
  loginWithPassword,
  normalizeServerUrl,
  requestAccess,
  type ServerConnection,
} from "../../lib/connection";

/** A server that answered `GET /api/auth/config`. */
interface CheckedServer {
  serverUrl: string;
  config: AuthConfig;
}

/** Turn an unknown thrown value into a message for the page. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

/**
 * The extension's redirect address for Keycloak. Admins must allow it in the
 * Keycloak client, so the page shows it. `undefined` if the API is missing.
 */
function keycloakRedirectAddress(): string | undefined {
  try {
    return browser.identity.getRedirectURL();
  } catch {
    return undefined;
  }
}

/** Ask for access; a browser error counts as "not granted". */
async function askAccess(addresses: string[]): Promise<boolean> {
  try {
    return await requestAccess(addresses);
  } catch {
    return false;
  }
}

/** The settings page component. */
export default function OptionsApp() {
  // `undefined` while loading, `null` when not connected.
  const [connection, setConnection] = useState<ServerConnection | null | undefined>(undefined);
  const [address, setAddress] = useState("");
  const [server, setServer] = useState<CheckedServer | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  // Whether the password field shows plain text (the "eye" button).
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The "Sync automatically" setting; shown as on until the stored value is read.
  const [autoSync, setAutoSyncState] = useState(true);

  // Quick save: the chosen category, the selectable categories and the current
  // shortcut (`undefined` while loading or unknown, "" when unassigned).
  const [quickCategory, setQuickCategory] = useState<CategoryId>(DEFAULT_QUICK_SAVE_CATEGORY);
  const [categories, setCategories] = useState<CategoryDefinition[]>([]);
  const [shortcut, setShortcut] = useState<string | undefined>(undefined);

  /** Read the stored connection again. */
  const loadConnection = useCallback(async (): Promise<void> => {
    try {
      setConnection((await getConnection()) ?? null);
    } catch (loadError) {
      setError(errorMessage(loadError));
      setConnection(null);
    }
  }, []);

  // Load once on mount, and again whenever the connection record changes
  // (for example when an expired Keycloak login removes it in the background).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async storage loader
    void loadConnection();
    const onChanged: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes) => {
      if (CONNECTION_KEY in changes) {
        void loadConnection();
      }
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [loadConnection]);

  // Load the automatic-sync setting once.
  useEffect(() => {
    void getAutoSync().then(setAutoSyncState, () => undefined);
  }, []);

  // Load the quick-save settings once.
  useEffect(() => {
    void getQuickSaveCategory().then(setQuickCategory, () => undefined);
    void getCategories().then(setCategories, () => undefined);
    void getQuickSaveShortcut().then(setShortcut, () => undefined);
  }, []);

  /** Store the chosen quick-save category; the background worker reads it on each keypress. */
  async function handleQuickCategoryChange(category: CategoryId): Promise<void> {
    const previous = quickCategory;
    setQuickCategory(category);
    try {
      await setQuickSaveCategory(category);
    } catch (saveError) {
      setQuickCategory(previous);
      setError(errorMessage(saveError));
    }
  }

  /** Store the checkbox value; the background worker reads it before each automatic sync. */
  async function handleAutoSyncChange(enabled: boolean): Promise<void> {
    setAutoSyncState(enabled);
    try {
      await setAutoSync(enabled);
    } catch (saveError) {
      setAutoSyncState(!enabled);
      setError(errorMessage(saveError));
    }
  }

  /** Step 1: check the address and ask the server for its login options. */
  async function handleCheckServer(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    let serverUrl: string;
    try {
      serverUrl = normalizeServerUrl(address);
    } catch (addressError) {
      setError(errorMessage(addressError));
      return;
    }

    // The permission prompt must come before any other `await` (see requestAccess).
    if (!(await askAccess([serverUrl]))) {
      setError("Without access to this address the extension cannot reach the server.");
      return;
    }

    setBusy(true);
    try {
      setServer({ serverUrl, config: await fetchAuthConfig(serverUrl) });
    } catch (checkError) {
      setError(errorMessage(checkError));
    } finally {
      setBusy(false);
    }
  }

  /** Step 2a: log in with username and password (local account or LDAP). */
  async function handlePasswordLogin(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!server) return;
    setError(null);
    setBusy(true);
    try {
      setConnection(
        await loginWithPassword(server.serverUrl, server.config.provider, { username, password }),
      );
      setServer(null);
    } catch (loginError) {
      setError(errorMessage(loginError));
    } finally {
      // The password is never kept longer than needed, and hidden again.
      setPassword("");
      setShowPassword(false);
      setBusy(false);
    }
  }

  /** Step 2b: log in through Keycloak's own login page. */
  async function handleKeycloakLogin(): Promise<void> {
    const oidc = server?.config.oidc;
    if (!server || !oidc) return;
    setError(null);

    // The extension talks to Keycloak's token endpoint, so it needs access to
    // Keycloak's address too. Again the first `await` after the click.
    if (!(await askAccess([oidc.issuer]))) {
      setError("Without access to Keycloak's address the login cannot finish.");
      return;
    }

    setBusy(true);
    try {
      setConnection(await loginWithKeycloakAccount(server.serverUrl, oidc));
      setServer(null);
    } catch (loginError) {
      setError(errorMessage(loginError));
    } finally {
      setBusy(false);
    }
  }

  /** Log out. `disconnect` forgets the login locally and does not wait for the server. */
  async function handleDisconnect(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      await disconnect();
      setConnection(null);
    } finally {
      setBusy(false);
    }
  }

  const redirectAddress = keycloakRedirectAddress();
  const passwordLabel =
    server?.config.provider === "ldap" ? "Directory (LDAP) account" : "Pocket account";

  return (
    <main className="options">
      <h1>Server connection</h1>
      <p className="muted">
        Saving pages works without a server. Connect one to sync your pocket later.
      </p>

      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {connection === undefined && <p className="muted">Loading…</p>}

      {connection && (
        <section aria-labelledby="connected-title">
          <h2 id="connected-title">Connected</h2>
          <p className="success">
            Connected as <strong>{connection.user.displayName}</strong>
          </p>
          <p className="muted">
            {connection.serverUrl} ·{" "}
            {connection.provider === "keycloak" ? "Keycloak" : passwordLabelFor(connection)}
          </p>
          <button type="button" onClick={() => void handleDisconnect()} disabled={busy}>
            Log out
          </button>
        </section>
      )}

      {connection === null && (
        <section aria-labelledby="server-title">
          <h2 id="server-title">1. Server address</h2>
          <form onSubmit={(event) => void handleCheckServer(event)}>
            <label htmlFor="server-address">Address of your Pocket server</label>
            <input
              id="server-address"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                // A new address invalidates the login options of the old one.
                setServer(null);
              }}
              placeholder="https://pocket.example.org"
              autoComplete="url"
            />
            <div className="form-actions">
              <button type="submit" disabled={busy || !address.trim()}>
                Continue
              </button>
            </div>
          </form>
        </section>
      )}

      {connection === null && server && (
        <section aria-labelledby="login-title">
          <h2 id="login-title">2. Log in</h2>

          {server.config.oidc && (
            <>
              <button type="button" onClick={() => void handleKeycloakLogin()} disabled={busy}>
                Log in with Keycloak
              </button>
              {redirectAddress && (
                <p className="form-hint">
                  The Keycloak client <code>{server.config.oidc.clientId}</code> must allow the
                  redirect URI <code>{redirectAddress}*</code> and the web origin{" "}
                  <code>{extensionOrigin()}</code> (or have Web origins set to <code>*</code>, as
                  the realm files of this project do).
                </p>
              )}
            </>
          )}

          <form onSubmit={(event) => void handlePasswordLogin(event)} aria-label={passwordLabel}>
            <h3>
              {server.config.oidc ? `Or with a ${passwordLabel.toLowerCase()}` : passwordLabel}
            </h3>
            {isUnencrypted(server.serverUrl) && (
              <p className="warning" role="note">
                This address is not encrypted (http). Your password would be readable on the
                network.
              </p>
            )}
            <label htmlFor="login-username">Username</label>
            <input
              id="login-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
            />
            <label htmlFor="login-password">Password</label>
            <div className="password-field">
              <input
                id="login-password"
                // Switching the type between "password" and "text" is how the
                // browser hides or shows what was typed.
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
              />
              <button
                type="button"
                className="eye-button"
                onClick={() => setShowPassword((shown) => !shown)}
                // aria-pressed tells screen readers whether the toggle is on.
                aria-pressed={showPassword}
                aria-label={showPassword ? "Hide password" : "Show password"}
                title={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? "🙈" : "👁"}
              </button>
            </div>
            <div className="form-actions">
              <button type="submit" disabled={busy || !username.trim() || !password}>
                {busy ? "Logging in…" : "Log in"}
              </button>
            </div>
          </form>
        </section>
      )}

      <section aria-labelledby="quick-save-title">
        <h2 id="quick-save-title">Quick save</h2>
        <p>Shortcut: {shortcut ? <kbd>{shortcut}</kbd> : <strong>not set</strong>}</p>
        <label htmlFor="quick-save-category">Quick-save category</label>
        <select
          id="quick-save-category"
          value={quickCategory}
          onChange={(event) => void handleQuickCategoryChange(event.target.value as CategoryId)}
        >
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.label}
            </option>
          ))}
        </select>
        <p className="form-hint">
          The shortcut saves the current tab into this category, like the right-click menu. Change
          the shortcut in Chrome at <code>chrome://extensions/shortcuts</code>, in Firefox via the
          gear menu on <code>about:addons</code> &rarr; &quot;Manage Extension Shortcuts&quot;.
        </p>
      </section>

      <section aria-labelledby="auto-sync-title">
        <h2 id="auto-sync-title">Sync</h2>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={autoSync}
            onChange={(event) => void handleAutoSyncChange(event.target.checked)}
          />{" "}
          Sync automatically
        </label>
        <p className="form-hint">
          While connected, saved or changed pages are uploaded a few seconds later and every 15
          minutes. Saving never waits for the server. Does nothing without a connection.
        </p>
      </section>

      <BackupSection />
      <StorageHealth />
    </main>
  );
}

/**
 * "Backup" section: export the pocket as a JSON file, or import one.
 *
 * Import is two steps: choosing a file only shows a preview (nothing is
 * written); the "Import" button applies it. All logic lives in `lib/backup.ts`.
 */
function BackupSection() {
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  /** Export button: build the file and let the browser download it. */
  async function handleExport(): Promise<void> {
    setMessage(null);
    setProblem(null);
    try {
      const backup = await exportPocket();
      setMessage(`Exported ${backup.pages.length} pages.`);
    } catch (exportError) {
      setProblem(errorMessage(exportError));
    }
  }

  /** File input: read the chosen file and show the preview. Writes nothing. */
  async function handleFile(file: File | undefined): Promise<void> {
    setMessage(null);
    setProblem(null);
    setPlan(null);
    if (!file) return;
    try {
      setPlan(await previewImport(await file.text()));
    } catch (importError) {
      setProblem(errorMessage(importError));
    }
  }

  /** Import button: write the previewed changes. */
  async function handleImport(): Promise<void> {
    if (!plan) return;
    try {
      await applyImport(plan);
      setMessage(
        `Imported ${plan.summary.newPages} new and ${plan.summary.updatedPages} updated pages.`,
      );
      setPlan(null);
    } catch (importError) {
      setProblem(errorMessage(importError));
    }
  }

  return (
    <section aria-labelledby="backup-title">
      <h2 id="backup-title">Backup</h2>
      {problem !== null && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {message !== null && <p className="success">{message}</p>}
      <button type="button" onClick={() => void handleExport()}>
        Export pocket (JSON)
      </button>
      <p className="form-hint">
        Saves your pages, custom categories and settings to a file. Your login is not included, and
        settings are not restored on import.
      </p>
      <label htmlFor="import-file">Import pocket</label>
      <input
        id="import-file"
        type="file"
        accept="application/json,.json"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Reset the input so choosing the same file again fires `change` again.
          event.target.value = "";
          void handleFile(file);
        }}
      />
      {plan && (
        <>
          <p role="status">
            {plan.summary.pagesInFile} pages, {plan.summary.newCategories} new categories,{" "}
            {plan.summary.duplicates} duplicates ({plan.summary.updatedPages} will be updated
            because the file is newer
            {plan.summary.skipped > 0 ? `, ${plan.summary.skipped} invalid records skipped` : ""}).
          </p>
          <button type="button" onClick={() => void handleImport()}>
            Import
          </button>
        </>
      )}
      <p className="form-hint">
        Importing only adds and updates pages; nothing is deleted. Imported pages are uploaded on
        the next sync.
      </p>
    </section>
  );
}

/** Human-readable name of a password-based login. */
function passwordLabelFor(connection: ServerConnection): string {
  return connection.provider === "ldap" ? "LDAP" : "Pocket account";
}
