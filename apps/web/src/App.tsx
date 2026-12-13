/**
 * Root component of the Pocket web app.
 *
 * It decides which view to show, with plain React state (no router library):
 * - a Keycloak callback in the URL (`?code=...&state=...`) is finished first;
 * - without a session the login screen is shown;
 * - with a session the list of synced pages is shown, plus a logout button;
 *   "Details" on a card switches to the detail view of that item.
 *
 * The session is kept in React state and mirrored to localStorage
 * (see `session.ts` for why).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import BackendStatus from "./BackendStatus";
import type { SyncedItem } from "@project-pocket/shared/api";
import ItemDetail from "./ItemDetail";
import ItemList from "./ItemList";
import LoginView from "./LoginView";
import { DEFAULT_QUERY, type ItemQuery } from "./pocketApi";
import { completeKeycloakLogin, isLoginCallback } from "./oidc";
import { endSession, getValidToken, loadSession, saveSession, type Session } from "./session";

interface AppProps {
  /** Goes to a URL (Keycloak login); tests replace it. */
  navigate?: (url: string) => void;
}

/** Root component: chooses between the login screen and the list, and owns the session. */
export default function App({ navigate }: AppProps) {
  // The lazy initializer runs once and reads a login from an earlier visit.
  const [session, setSession] = useState<Session | null>(() => loadSession());
  // The view: null = the list, an item = its detail view. The list's page
  // (offset) and the filters are kept here too, so "Back" returns to the
  // same result the user left.
  const [openItem, setOpenItem] = useState<SyncedItem | null>(null);
  const [listOffset, setListOffset] = useState(0);
  const [filters, setFilters] = useState<ItemQuery>(DEFAULT_QUERY);
  // The item whose detail view was just closed; the list focuses its Details button
  // (keyboard users would otherwise start again at the top of the page).
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // True while we finish a Keycloak login after the redirect back.
  const [finishing, setFinishing] = useState(() => isLoginCallback(window.location.search));
  // The latest session for async code: a closure would see an outdated one
  // after a token refresh. Kept in sync by `updateSession`, the only place
  // that changes the session.
  const sessionRef = useRef(session);
  // React StrictMode runs effects twice in development. The code in the URL
  // is single-use, so the callback must be handled only once.
  const callbackHandled = useRef(false);

  /** Replace the session in state and storage (null = logged out). */
  const updateSession = useCallback((next: Session | null) => {
    sessionRef.current = next;
    saveSession(next);
    setSession(next);
  }, []);

  // Finish a Keycloak login: exchange the code from the URL for tokens.
  useEffect(() => {
    if (!isLoginCallback(window.location.search) || callbackHandled.current) return;
    callbackHandled.current = true;
    const search = window.location.search;
    // Remove `?code=...` from the address bar so a reload cannot replay it.
    window.history.replaceState(null, "", window.location.pathname);
    completeKeycloakLogin(search)
      .then((login) => {
        updateSession({ kind: "keycloak", ...login });
        setNotice(null);
      })
      .catch((error: unknown) => {
        setNotice(error instanceof Error ? error.message : "The Keycloak login failed.");
      })
      .finally(() => setFinishing(false));
  }, [updateSession]);

  /**
   * Give the list a valid token. A Keycloak token is renewed here, shortly
   * before it expires, and the renewed session is stored.
   */
  const getToken = useCallback(async (): Promise<string> => {
    const current = sessionRef.current;
    if (!current) throw new Error("Not logged in.");
    const result = await getValidToken(current);
    if (result.session !== current) updateSession(result.session);
    return result.token;
  }, [updateSession]);

  /** Back to the login, with an explanation (token expired or refused). */
  const expire = useCallback(
    (message: string) => {
      // Also end the session on the server (best effort), so an offline token
      // that was refused for another reason does not stay valid for 30 days.
      if (sessionRef.current) void endSession(sessionRef.current);
      updateSession(null);
      setOpenItem(null);
      setReturnFocusId(null);
      setListOffset(0);
      setFilters(DEFAULT_QUERY);
      setNotice(message);
    },
    [updateSession],
  );

  /** Apply new filters or sort order. A different result set starts on its first page. */
  function changeFilters(next: ItemQuery) {
    setFilters(next);
    setListOffset(0);
  }

  /** Log out: forget the session at once, then tell the server in the background. */
  function logout() {
    const ending = sessionRef.current;
    updateSession(null);
    setOpenItem(null);
    setReturnFocusId(null);
    setListOffset(0);
    setFilters(DEFAULT_QUERY);
    setNotice(null);
    if (ending) void endSession(ending);
  }

  return (
    <div className="page">
      {/* Keyboard users jump past the header with their first Tab (WCAG 2.4.1). It is
          invisible until it has focus (see `.skip-link` in styles.css). */}
      <a className="skip-link" href="#main">
        Skip to the content
      </a>
      <header className="topbar">
        <div>
          <p className="eyebrow">Project Pocket</p>
          <h1>{session ? "Your pocket" : "Everything important, in one pocket."}</h1>
        </div>
        {session && (
          <button type="button" className="btn-secondary" onClick={logout}>
            Log out
          </button>
        )}
      </header>

      {/* tabIndex -1 lets the skip link move focus here without adding a Tab stop. */}
      <main id="main" tabIndex={-1}>
        {finishing && (
          <p className="muted" role="status">
            Finishing the Keycloak login…
          </p>
        )}
        {!finishing && !session && (
          <>
            <LoginView
              notice={notice}
              navigate={navigate}
              onLoggedIn={(next) => {
                setNotice(null);
                updateSession(next);
              }}
            />
            <BackendStatus />
          </>
        )}
        {!finishing && session && openItem && (
          <ItemDetail
            item={openItem}
            getToken={getToken}
            onExpired={expire}
            onBack={() => {
              // Remember the item so the list can put focus back on its Details button.
              setReturnFocusId(openItem.id);
              setOpenItem(null);
            }}
          />
        )}
        {!finishing && session && !openItem && (
          <ItemList
            getToken={getToken}
            onExpired={expire}
            offset={listOffset}
            filters={filters}
            onFiltersChange={changeFilters}
            onOffsetChange={setListOffset}
            focusItemId={returnFocusId}
            onOpen={setOpenItem}
          />
        )}
      </main>

      <footer className="muted">Pocket web app · FastAPI backend</footer>
    </div>
  );
}
