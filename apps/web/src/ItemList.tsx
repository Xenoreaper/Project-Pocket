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
import { useEffect, useRef, useState } from "react";
import { showsBadge } from "./badgeHelpers";
import ExportActions from "./ExportActions";
import { canExportItem } from "./exportHelpers";
import ExtractionBadge from "./ExtractionBadge";
import { formatDate, safeHref, siteOf } from "./itemFormat";
import ItemFilters from "./ItemFilters";
import { AuthExpiredError, fetchFacets, fetchItems, hasFilters, type ItemQuery } from "./pocketApi";
import { ShoppingCheckbox, ShoppingListBar } from "./ShoppingList";
import { useShoppingSelection } from "./useShoppingSelection";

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
  /**
   * The item whose detail view was just closed: its Details button gets the keyboard
   * focus once the cards are on screen (so "Back" does not drop focus to the page top).
   */
  focusItemId?: string | null;
  /** Called when the user opens one item. */
  onOpen: (item: SyncedItem) => void;
}

/** UI state of the list. */
type ListState =
  | { status: "loading" }
  | { status: "ok"; items: SyncedItem[]; total: number }
  | { status: "error"; message: string };

/** Paged list of synced pages. */
export default function ItemList({
  getToken,
  onExpired,
  offset,
  filters,
  onFiltersChange,
  onOffsetChange,
  focusItemId = null,
  onOpen,
}: ItemListProps) {
  const [state, setState] = useState<ListState>({ status: "loading" });
  // The (visually hidden) heading of the results. After paging, focus moves here: the
  // old page's buttons are gone, and without this focus would fall back to the page top.
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const focusResultsAfterLoad = useRef(false);
  // True once the Details button of `focusItemId` has been focused (only once per mount).
  const returnedFocus = useRef(false);
  // Incrementing this re-runs the effect: the Retry button.
  const [attempt, setAttempt] = useState(0);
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

  // After a page change has loaded, move focus to the results heading.
  useEffect(() => {
    if (state.status === "ok" && focusResultsAfterLoad.current) {
      focusResultsAfterLoad.current = false;
      resultsHeading.current?.focus();
    }
  }, [state]);

  /** Show the loading text at once, then load another page (the effect reacts to `offset`). */
  function goTo(nextOffset: number) {
    focusResultsAfterLoad.current = true;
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
      // role="status" is a polite live region: screen readers announce the text.
      return (
        <p className="muted" role="status">
          Loading your pages…
        </p>
      );
    }
    if (state.status === "error") {
      return (
        <section className="card" aria-label="Error">
          <p className="error" role="alert">
            {state.message}
          </p>
          <button type="button" className="btn-secondary" onClick={retry}>
            Retry
          </button>
        </section>
      );
    }

    const { items, total } = state;
    if (total === 0) {
      // Both empty states say what to do next. Not an alert: nothing went wrong.
      return hasFilters(filters) ? (
        <p className="muted" role="status">
          No pages match these filters. Change the search or the filters, or press &quot;Reset
          filters&quot; to see all your pages again.
        </p>
      ) : (
        <p className="muted" role="status">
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
        {/* The page has an h1 and the cards below are h3: this h2 keeps the heading order
            gapless. It is hidden visually (the filter bar already makes the purpose clear)
            but read by screen readers, and it receives focus after paging. */}
        <h2 className="visually-hidden" tabIndex={-1} ref={resultsHeading}>
          Your saved pages
        </h2>
        <ShoppingListBar selection={shopping} getToken={getToken} onExpired={onExpired} />
        <ul className="items">
          {items.map((item) => {
            const href = safeHref(item.url);
            // Only a recipe the server has ("ok" or "done") can be exported or put on
            // the shopping list (see canExportItem).
            const hasRecipe = canExportItem(item);
            return (
              <li key={item.id} className={`card item${showsBadge(item) ? " has-badge" : ""}`}>
                <ExtractionBadge item={item} />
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
                {hasRecipe && <ShoppingCheckbox item={item} selection={shopping} />}
                {hasRecipe && (
                  <ExportActions item={item} getToken={getToken} onExpired={onExpired} />
                )}
                <button
                  type="button"
                  className="btn-secondary open-item"
                  aria-label={`Details: ${item.title}`}
                  // Ref callback: React calls it with the DOM node once the button exists, so
                  // the focus call needs no extra effect or lookup. It returns focus to the
                  // card the user came back from; `returnedFocus` makes it happen only once
                  // (the callback is a new function on every render).
                  ref={(button) => {
                    if (button && item.id === focusItemId && !returnedFocus.current) {
                      returnedFocus.current = true;
                      button.focus();
                    }
                  }}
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
            className="btn-secondary"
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
            className="btn-secondary"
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
