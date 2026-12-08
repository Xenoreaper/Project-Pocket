/**
 * The list of the logged-in user's synced pages, newest first, with paging.
 *
 * The server only returns the user's own items (the token decides), so this
 * component never filters by user. It asks for one page at a time
 * (`limit`/`offset`) and shows Previous/Next buttons. Each card has a
 * "Details" button that opens the item (the parent switches the view).
 * The current offset lives in the parent, so coming back from the detail view
 * shows the same page again.
 */
import type { SyncedItem } from "@project-pocket/shared/api";
import { useEffect, useState } from "react";
import { formatDate, safeHref, siteOf } from "./itemFormat";
import { AuthExpiredError, fetchItems } from "./pocketApi";

/** How many items one page shows. */
export const PAGE_SIZE = 20;

interface ItemListProps {
  /** Returns a valid token (renewing it if needed); throws AuthExpiredError. */
  getToken: () => Promise<string>;
  /** Called when the login is no longer valid; the parent shows the login. */
  onExpired: (message: string) => void;
  /** Offset of the page to show (kept by the parent across detail views). */
  offset: number;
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

/** Paged list of synced pages. */
export default function ItemList({
  getToken,
  onExpired,
  offset,
  onOffsetChange,
  onOpen,
}: ItemListProps) {
  const [state, setState] = useState<ListState>({ status: "loading" });
  // Incrementing this re-runs the effect: the Retry button.
  const [attempt, setAttempt] = useState(0);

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
    onOffsetChange(nextOffset);
  }

  /** Load the current page again after an error. */
  function retry() {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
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
