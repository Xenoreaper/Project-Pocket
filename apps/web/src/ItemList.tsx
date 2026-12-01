/**
 * The list of the logged-in user's synced pages, newest first, with paging.
 *
 * The server only returns the user's own items (the token decides), so this
 * component never filters by user. It asks for one page at a time
 * (`limit`/`offset`) and shows Previous/Next buttons.
 */
import type { SyncedItem } from "@project-pocket/shared/api";
import { useEffect, useState } from "react";
import { AuthExpiredError, fetchItems } from "./pocketApi";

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
