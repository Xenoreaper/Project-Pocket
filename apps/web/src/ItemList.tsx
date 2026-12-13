/**
 * The list of the logged-in user's synced pages, with search, filters,
 * sorting and paging.
 *
 * The server only returns the user's own items (the token decides), so this
 * component never filters by user. Search, filters and sort order are sent to
 * the server as query parameters, together with one page (`limit`/`offset`).
 * Why on the server and not in the browser: the list is paged, so the browser
 * only ever holds 20 items; filtering those would hide matches on other pages
 * and make "1-20 of N" wrong. Each card has a "Details" button that opens the
 * item (the parent switches the view). The filters and the offset live in the
 * parent, so coming back from the detail view shows the same result again.
 */
import type { ItemFacets, SyncedItem } from "@project-pocket/shared/api";
import { useEffect, useState } from "react";
import { saveBlob } from "./download";
import { formatDate, safeHref, siteOf } from "./itemFormat";
import ItemFilters from "./ItemFilters";
import { ShoppingCheckbox, ShoppingListBar } from "./ShoppingList";
import { useShoppingSelection } from "./useShoppingSelection";
import {
  AuthExpiredError,
  downloadMealieExport,
  downloadRecipeCsv,
  fetchFacets,
  fetchItems,
  hasFilters,
  sendRecipeToMealie,
  type ItemQuery,
} from "./pocketApi";

/** How many items one page shows. */
export const PAGE_SIZE = 20;

interface ItemListProps {
  /** Returns a valid token (renewing it if needed); throws AuthExpiredError. */
  getToken: () => Promise<string>;
  /** Called when the login is no longer valid; the parent shows the login. */
  onExpired: (message: string) => void;
  /** Offset of the page to show (kept by the parent across detail views). */
  offset: number;
  /** The applied search, filters and sort order (kept by the parent). */
  filters: ItemQuery;
  /** Called when the user changes a filter; the parent also resets the offset to 0. */
  onFiltersChange: (filters: ItemQuery) => void;
  /** Called when the user pages forward or back. */
  onOffsetChange: (offset: number) => void;
  /** Called when the user opens one item. */
  onOpen: (item: SyncedItem) => void;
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
 * Does this item get a status badge? Only failed (red), still being extracted
 * (blue) and never extracted (grey) do.
 */
function showsBadge(item: SyncedItem): boolean {
  return (
    item.extractionStatus === "failed" ||
    item.extractionStatus === "pending" ||
    item.extractionStatus === null
  );
}

/** Paged list of synced pages. */
export default function ItemList({
  getToken,
  onExpired,
  offset,
  filters,
  onFiltersChange,
  onOffsetChange,
  onOpen,
}: ItemListProps) {
  const [state, setState] = useState<ListState>({ status: "loading" });
  // Incrementing this re-runs the effect: the Retry button.
  const [attempt, setAttempt] = useState(0);
  // The running export, if any. All export buttons are disabled meanwhile, so a
  // double click cannot send the same recipe to Mealie twice.
  const [running, setRunning] = useState<RunningExport | null>(null);
  const [notice, setNotice] = useState<ActionNotice | null>(null);
  // The categories and tags for the filter selects. Optional: if loading them
  // fails the list still works, the selects just stay empty.
  const [facets, setFacets] = useState<ItemFacets | null>(null);
  // The recipes ticked for the shopping list (#14); lives here so paging keeps it.
  const shopping = useShoppingSelection();

  // `useEffect` runs after the first render. Empty dependency list = only once
  // per mount (again after coming back from the detail view, which also picks
  // up tags of items synced in the meantime).
  useEffect(() => {
    let cancelled = false;
    getToken()
      .then(fetchFacets)
      .then((loaded) => {
        if (!cancelled) setFacets(loaded);
      })
      .catch(() => {
        // Ignored on purpose: the list request below reports login problems.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // `cancelled` drops the answer of an outdated request (fast paging, unmount).
    let cancelled = false;
    getToken()
      .then((token) => fetchItems(token, PAGE_SIZE, offset, filters))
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
    // on every render; reloading for that would loop. Only offset, filters and
    // attempt reload (`filters` is replaced, never changed in place).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offset, filters, attempt]);

  /** Show the loading text at once, then load another page (the effect reacts to `offset`). */
  function goTo(nextOffset: number) {
    setState({ status: "loading" });
    onOffsetChange(nextOffset);
  }

  /** Apply new filters: show "loading" at once; the parent resets the offset to 0. */
  function changeFilters(next: ItemQuery) {
    setState({ status: "loading" });
    onFiltersChange(next);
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

  // The filter bar stays on screen while the list loads, so the user's typing
  // and focus are not lost; only the part below it changes.
  return (
    <>
      <ItemFilters filters={filters} facets={facets} onChange={changeFilters} />
      {renderResults()}
    </>
  );

  /** The part below the filter bar: loading text, error, empty message or the cards. */
  function renderResults() {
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
      return hasFilters(filters) ? (
        <p className="muted">No pages match these filters.</p>
      ) : (
        <p className="muted">
          No synced pages yet. Save a page with the browser extension and press &quot;Sync
          now&quot;.
        </p>
      );
    }
    return renderPage(items, total);
  }

  /** The cards of one page and the pager. */
  function renderPage(items: SyncedItem[], total: number) {
    const from = offset + 1;
    const to = offset + items.length;
    return (
      <>
        <ShoppingListBar selection={shopping} getToken={getToken} onExpired={onExpired} />
        <ul className="items">
          {items.map((item) => {
            const href = safeHref(item.url);
            // Only a recipe the server has ("ok" = extracted, "done" = edited by the
            // user) can be exported; the backend answers 409 for the others, so the
            // buttons are hidden instead.
            const canExport = item.extractionStatus === "ok" || item.extractionStatus === "done";
            const itemNotice = notice?.itemId === item.id ? notice : null;
            // Every action waits while one runs, but only the active button says so.
            const isBusy = running !== null;
            const activeAction = running?.itemId === item.id ? running.action : null;
            return (
              <li key={item.id} className={`card item${showsBadge(item) ? " has-badge" : ""}`}>
                {/* "ok" and "not_applicable" show nothing; only problems and waiting are flagged. */}
                {item.extractionStatus === "failed" && (
                  <span className="status-badge status-red item-badge">No recipe</span>
                )}
                {item.extractionStatus === "pending" && (
                  <span className="status-badge status-blue item-badge">Extracting…</span>
                )}
                {item.extractionStatus === null && (
                  <span className="status-badge status-grey item-badge">Not extracted yet</span>
                )}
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
                {canExport && <ShoppingCheckbox item={item} selection={shopping} />}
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
                <button
                  type="button"
                  className="secondary open-item"
                  aria-label={`Details: ${item.title}`}
                  onClick={() => onOpen(item)}
                >
                  Details
                </button>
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
}
