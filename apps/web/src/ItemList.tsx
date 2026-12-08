/**
 * The list of the logged-in user's synced pages, newest first, with paging.
 *
 * The server only returns the user's own items (the token decides), so this
 * component never filters by user. It asks for one page at a time
 * (`limit`/`offset`) and shows Previous/Next buttons.
 */
import type { SyncedItem } from "@project-pocket/shared/api";
import { useEffect, useState } from "react";
import { saveBlob } from "./download";
import {
  AuthExpiredError,
  downloadMealieExport,
  downloadRecipeCsv,
  fetchItems,
  sendRecipeToMealie,
} from "./pocketApi";

/** How many items one page shows. */
export const PAGE_SIZE = 20;

interface ItemListProps {
  /** Returns a valid token (renewing it if needed); throws AuthExpiredError. */
  getToken: () => Promise<string>;
  /** Called when the login is no longer valid; the parent shows the login. */
  onExpired: (message: string) => void;
}

/** UI state of the list. */
type ListState =
  | { status: "loading" }
  | { status: "ok"; items: SyncedItem[]; total: number }
  | { status: "error"; message: string };

/** Which export action is running, so its button can show a busy label. */
type ExportAction = "json" | "csv" | "push";

/** The export that is currently running, if any. */
interface RunningExport {
  itemId: string;
  action: ExportAction;
}

/** One line of feedback below an item, after an export action. */
interface ActionNotice {
  itemId: string;
  message: string;
  isError: boolean;
}

/** Default message if something other than an Error was thrown. */
const UNKNOWN_EXPORT_ERROR = "The export failed.";

/**
 * Only http(s) addresses become links. A saved page's URL comes from outside,
 * and a `javascript:` link would run code when clicked.
 */
function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/** The site to show: the page's own name, else the host of its URL. */
function siteOf(item: SyncedItem): string {
  if (item.siteName) return item.siteName;
  try {
    return new URL(item.url).hostname;
  } catch {
    return "";
  }
}

/** Format an ISO timestamp for the reader's locale; the raw text if it is invalid. */
function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString();
}

/** Paged list of synced pages. */
export default function ItemList({ getToken, onExpired }: ItemListProps) {
  const [offset, setOffset] = useState(0);
  const [state, setState] = useState<ListState>({ status: "loading" });
  // Incrementing this re-runs the effect: the Retry button.
  const [attempt, setAttempt] = useState(0);
  // The running export, if any. All export buttons are disabled meanwhile, so a
  // double click cannot send the same recipe to Mealie twice.
  const [running, setRunning] = useState<RunningExport | null>(null);
  const [notice, setNotice] = useState<ActionNotice | null>(null);

  useEffect(() => {
    // `cancelled` drops the answer of an outdated request (fast paging, unmount).
    let cancelled = false;
    getToken()
      .then((token) => fetchItems(token, PAGE_SIZE, offset))
      .then((response) => {
        if (!cancelled) {
          setState({ status: "ok", items: response.items, total: response.total });
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof AuthExpiredError) {
          onExpired(error.message);
          return;
        }
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Could not load your pages.",
        });
      });
    return () => {
      cancelled = true;
    };
    // `getToken` and `onExpired` come from the parent and may change identity
    // on every render; reloading for that would loop. Only offset/attempt reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offset, attempt]);

  /** Show the loading text at once, then load another page (the effect reacts to `offset`). */
  function goTo(nextOffset: number) {
    setState({ status: "loading" });
    setOffset(nextOffset);
  }

  /** Load the current page again after an error. */
  function retry() {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }

  /**
   * Run one export action for an item and report the result.
   *
   * Downloads save a file; the push shows the slug Mealie assigned. A 401 ends
   * the session like everywhere else (the parent shows the login screen).
   */
  async function runExport(item: SyncedItem, action: ExportAction) {
    setRunning({ itemId: item.id, action });
    setNotice(null);
    try {
      const token = await getToken();
      if (action === "json") {
        const file = await downloadMealieExport(token, item.id);
        saveBlob(file.blob, file.filename);
        setNotice({ itemId: item.id, message: "Mealie JSON downloaded.", isError: false });
      } else if (action === "csv") {
        const file = await downloadRecipeCsv(token, item.id);
        saveBlob(file.blob, file.filename);
        setNotice({ itemId: item.id, message: "CSV downloaded.", isError: false });
      } else {
        const result = await sendRecipeToMealie(token, item.id);
        setNotice({
          itemId: item.id,
          message: `Saved to Mealie as "${result.slug}".`,
          isError: false,
        });
      }
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        onExpired(error.message);
        return;
      }
      setNotice({
        itemId: item.id,
        message: error instanceof Error ? error.message : UNKNOWN_EXPORT_ERROR,
        isError: true,
      });
    } finally {
      setRunning(null);
    }
  }

  if (state.status === "loading") {
    return <p className="muted">Loading your pages…</p>;
  }
  if (state.status === "error") {
    return (
      <section className="card">
        <p className="error" role="alert">
          {state.message}
        </p>
        <button type="button" onClick={retry}>
          Retry
        </button>
      </section>
    );
  }

  const { items, total } = state;
  if (total === 0) {
    return (
      <p className="muted">
        No synced pages yet. Save a page with the browser extension and press &quot;Sync now&quot;.
      </p>
    );
  }
  const from = offset + 1;
  const to = offset + items.length;

  return (
    <>
      <ul className="items">
        {items.map((item) => {
          const href = safeHref(item.url);
          // Only a successfully extracted recipe can be exported; the backend
          // answers 409 for the others, so the buttons are hidden instead.
          const canExport = item.extractionStatus === "ok";
          const itemNotice = notice?.itemId === item.id ? notice : null;
          // Every action waits while one runs, but only the active button says so.
          const isBusy = running !== null;
          const activeAction = running?.itemId === item.id ? running.action : null;
          return (
            <li key={item.id} className="card item">
              <h3>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {item.title}
                  </a>
                ) : (
                  item.title
                )}
              </h3>
              <p className="muted">
                {siteOf(item)} · saved {formatDate(item.savedAt)}
              </p>
              <ul className="chips">
                <li>{item.categoryLabel}</li>
                {item.tags.map((tag) => (
                  <li key={tag} className="tag">
                    {tag}
                  </li>
                ))}
              </ul>
              {canExport && (
                <div className="actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={isBusy}
                    onClick={() => void runExport(item, "json")}
                  >
                    {activeAction === "json" ? "Downloading…" : "Mealie JSON"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={isBusy}
                    onClick={() => void runExport(item, "csv")}
                  >
                    {activeAction === "csv" ? "Downloading…" : "CSV"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={isBusy}
                    onClick={() => void runExport(item, "push")}
                  >
                    {activeAction === "push" ? "Sending…" : "Send to Mealie"}
                  </button>
                </div>
              )}
              {itemNotice && (
                <p
                  className={itemNotice.isError ? "error" : "muted"}
                  role={itemNotice.isError ? "alert" : "status"}
                >
                  {itemNotice.message}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <nav className="pager" aria-label="Pages of results">
        <button
          type="button"
          className="secondary"
          disabled={offset === 0}
          onClick={() => goTo(Math.max(0, offset - PAGE_SIZE))}
        >
          Previous
        </button>
        <span className="muted">
          {from}–{to} of {total}
        </span>
        <button
          type="button"
          className="secondary"
          disabled={to >= total}
          onClick={() => goTo(offset + PAGE_SIZE)}
        >
          Next
        </button>
      </nav>
    </>
  );
}
