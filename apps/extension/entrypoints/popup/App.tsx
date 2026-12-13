/**
 * The extension popup — the user's local pocket.
 *
 * The popup is a normal React app rendered in an extension page. It reads from
 * `browser.storage.local` through `lib/storage.ts`; the background worker
 * writes to the same storage when the user uses the context menu. There is no
 * server involved in M1.
 *
 * UI structure:
 * - header with the saved-page count;
 * - the server connection status (login happens on the settings page);
 * - search, category chips, a tag filter and a sort order;
 * - one `PageCard` per page (open, recategorise, edit tags/note, delete);
 * - a small form for creating custom categories plus rename/delete controls
 *   for the existing ones (`CategoryManager`).
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { CategoryDefinition, CategoryId, SavedPage } from "@project-pocket/shared";
import { browser } from "wxt/browser";
import { getConnection, type ServerConnection } from "../../lib/connection";
import {
  addCategory,
  deleteCategory,
  deletePage,
  getCategories,
  getPages,
  needsSync,
  renameCategory,
  serverIdOf,
  updatePage,
} from "../../lib/storage";
import { getCurrentWindowId, openSidePanel } from "../../lib/side-panel";
import CategoryManager from "./CategoryManager";
import ConnectionStatus from "./ConnectionStatus";
import PageCard from "./PageCard";
import {
  ALL_CATEGORIES,
  SORT_OPTIONS,
  collectTags,
  filterPages,
  sortPages,
  type CategoryFilter,
  type SortOrder,
} from "./pageFilters";

/** Turn an unknown thrown value into a message we can show in the popup. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

/**
 * Main popup component. The side panel renders the same component with
 * `layout="sidepanel"`: wider, no height limit, no "open in side panel" button.
 *
 * React hooks used here:
 * - `useState` keeps data and form state;
 * - `useEffect` loads data on mount and subscribes to storage changes;
 * - `useMemo` derives the visible list without recomputing on every render;
 * - `useCallback` keeps the reload function stable for the effect.
 */
export default function App({ layout = "popup" }: { layout?: "popup" | "sidepanel" }) {
  const [pages, setPages] = useState<SavedPage[]>([]);
  const [categories, setCategories] = useState<CategoryDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<CategoryFilter>(ALL_CATEGORIES);
  const [search, setSearch] = useState("");
  // The tag filter keeps the spelling the user picked; matching ignores case.
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [sortOrder, setSortOrder] = useState<SortOrder>("newest");
  const [newCategory, setNewCategory] = useState("");
  const [addingCategory, setAddingCategory] = useState(false);
  const [busyPageId, setBusyPageId] = useState<string | null>(null);
  // `null` when no server is connected; sync badges are only shown when one is.
  const [connection, setConnection] = useState<ServerConnection | null>(null);
  // Id of this window, fetched on mount so the click handler can open the side
  // panel without awaiting anything (the browser needs the user gesture intact).
  const [windowId, setWindowId] = useState<number | undefined>(undefined);

  useEffect(() => {
    void getCurrentWindowId().then(setWindowId, () => undefined);
  }, []);

  /**
   * Reload pages, categories and the server connection together.
   * `Promise.all` keeps the UI consistent: we never render a list filtered by
   * a category that has not loaded yet.
   */
  const loadData = useCallback(async (): Promise<void> => {
    try {
      const [nextPages, nextCategories, nextConnection] = await Promise.all([
        getPages(),
        getCategories(),
        getConnection(),
      ]);
      setPages(nextPages);
      setCategories(nextCategories);
      setConnection(nextConnection ?? null);
      setError(null);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial load. StrictMode may run effects twice in development; the second
  // read is harmless and helps catch accidental write-on-read code.
  useEffect(() => {
    // `loadData` is async and only updates state after awaiting storage, so
    // this is the intended "sync with an external system" effect. The lint
    // rule cannot see through the callback and would prefer an unnecessary
    // state-library indirection.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async storage loader
    void loadData();
  }, [loadData]);

  // If the background worker saves a page while the popup is open, the storage
  // event lets us refresh without polling. We only react to pocket keys, not
  // unrelated extension storage.
  useEffect(() => {
    const handleStorageChange: Parameters<typeof browser.storage.onChanged.addListener>[0] = (
      changes,
      areaName,
    ) => {
      if (areaName !== "local") {
        return;
      }
      const pocketChanged = Object.keys(changes).some((key) => key.startsWith("pocket:v1:"));
      if (pocketChanged) {
        void loadData();
      }
    };

    browser.storage.onChanged.addListener(handleStorageChange);
    return () => {
      browser.storage.onChanged.removeListener(handleStorageChange);
    };
  }, [loadData]);

  // Counts on filter chips show how many pages each category contains; they
  // intentionally ignore the search box so the chips do not jump around while
  // the user types.
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const page of pages) {
      counts.set(page.category, (counts.get(page.category) ?? 0) + 1);
    }
    return counts;
  }, [pages]);

  // Every tag in the pocket for the tag select (one entry per spelling, ignoring case).
  const allTags = useMemo(() => collectTags(pages), [pages]);

  // The tag the select shows. If the chosen tag no longer exists (its last page
  // was deleted or retagged) this becomes `null`, i.e. "no tag filter", so the
  // list never stays empty because of a filter the user cannot see.
  const selectedTag =
    activeTag === null
      ? null
      : (allTags.find((tag) => tag.toLowerCase() === activeTag.toLowerCase()) ?? null);

  // Category AND tag AND search must match; then the result is sorted.
  const visiblePages = useMemo(
    () =>
      sortPages(
        filterPages(pages, { category: activeCategory, tag: selectedTag, search }),
        sortOrder,
      ),
    [activeCategory, pages, search, selectedTag, sortOrder],
  );

  /**
   * Run a write, then reload from storage so the UI reflects exactly what was
   * persisted (including normalisation performed by the storage layer).
   *
   * @returns `null` on success, otherwise the error message (also shown in the
   *   banner). Callers like `CategoryManager` repeat the message inline in their
   *   form, so their handlers simply pass the result through.
   */
  const runMutation = useCallback(
    async (operation: () => Promise<unknown>): Promise<string | null> => {
      setError(null);
      try {
        await operation();
        await loadData();
        return null;
      } catch (mutationError) {
        const message = errorMessage(mutationError);
        setError(message);
        return message;
      }
    },
    [loadData],
  );

  /** Change a page's category from the select on its card. */
  async function handleRecategorise(pageId: string, category: CategoryId): Promise<void> {
    setBusyPageId(pageId);
    await runMutation(() => updatePage(pageId, { category }));
    setBusyPageId(null);
  }

  /** Save the edited tag/note form. Returns whether the card may close. */
  async function handleSaveDetails(
    pageId: string,
    details: { tags: string[]; note: string },
  ): Promise<boolean> {
    setBusyPageId(pageId);
    // `null` means the write went through and the form may close.
    const failure = await runMutation(() => updatePage(pageId, details));
    setBusyPageId(null);
    return failure === null;
  }

  /** Confirm and delete a page. `window.confirm` is available in a popup. */
  async function handleDelete(page: SavedPage): Promise<void> {
    // A page with a server copy is deleted there too, at the next sync (issue #19).
    const serverNote =
      serverIdOf(page) !== undefined
        ? " It will also be deleted on the server at the next sync."
        : "";
    const confirmed = window.confirm(`Delete "${page.title}" from your pocket?${serverNote}`);
    if (!confirmed) {
      return;
    }

    setBusyPageId(page.id);
    await runMutation(() => deletePage(page.id));
    setBusyPageId(null);
  }

  /** Create a custom category; the background worker rebuilds the menu. */
  async function handleAddCategory(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!newCategory.trim() || addingCategory) {
      return;
    }

    setAddingCategory(true);
    // Keep the typed name on failure so the user can correct it.
    const failure = await runMutation(() => addCategory(newCategory));
    if (failure === null) {
      setNewCategory("");
    }
    setAddingCategory(false);
  }

  /**
   * Rename a custom category from the management list. The error message (or
   * `null`) is passed through to `CategoryManager`, which repeats it inline in
   * its form and closes the form only on success.
   */
  async function handleRenameCategory(id: CategoryId, label: string): Promise<string | null> {
    return runMutation(() => renameCategory(id, label));
  }

  /** Delete a custom category and move its pages to `moveTo`. */
  async function handleDeleteCategory(id: CategoryId, moveTo: CategoryId): Promise<string | null> {
    return runMutation(() => deleteCategory(id, moveTo));
  }

  /**
   * Open the side panel, then close the popup (Chrome keeps it open otherwise).
   * Must stay a direct click handler: both browsers require a user gesture.
   */
  async function handleOpenSidePanel(): Promise<void> {
    try {
      if (await openSidePanel(windowId)) {
        window.close();
      } else {
        setError("This browser has no side panel.");
      }
    } catch (openError) {
      setError(errorMessage(openError));
    }
  }

  const pageCountLabel = `${pages.length} saved ${pages.length === 1 ? "page" : "pages"}`;

  return (
    <main className={layout === "sidepanel" ? "popup sidepanel" : "popup"}>
      <header className="header">
        <div>
          <h1>Project Pocket</h1>
          <p className="subtitle">Everything important from any page, in one pocket.</p>
        </div>
        <span className="count" aria-label={pageCountLabel}>
          {pages.length}
        </span>
      </header>

      {layout === "popup" && (
        <button
          type="button"
          className="side-panel-button"
          disabled={windowId === undefined}
          onClick={() => void handleOpenSidePanel()}
        >
          Open in side panel
        </button>
      )}

      <ConnectionStatus connection={connection} unsyncedCount={pages.filter(needsSync).length} />

      <section className="search" aria-label="Search and filter">
        <label className="field-label" htmlFor="page-search">
          Search
        </label>
        <input
          id="page-search"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Title, tag, note…"
        />

        <div className="filters" aria-label="Filter by category">
          <button
            type="button"
            className="chip"
            aria-pressed={activeCategory === ALL_CATEGORIES}
            onClick={() => setActiveCategory(ALL_CATEGORIES)}
          >
            All <span className="chip-count">{pages.length}</span>
          </button>
          {categories.map((category) => (
            <button
              key={category.id}
              type="button"
              className="chip"
              aria-pressed={activeCategory === category.id}
              onClick={() => setActiveCategory(category.id)}
            >
              {category.label}{" "}
              <span className="chip-count">{categoryCounts.get(category.id) ?? 0}</span>
            </button>
          ))}
        </div>

        <div className="list-options">
          <div>
            <label className="field-label" htmlFor="tag-filter">
              Tag
            </label>
            <select
              id="tag-filter"
              value={selectedTag ?? ""}
              onChange={(event) => setActiveTag(event.target.value || null)}
            >
              <option value="">All tags</option>
              {allTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="sort-order">
              Sort by
            </label>
            <select
              id="sort-order"
              value={sortOrder}
              onChange={(event) => setSortOrder(event.target.value as SortOrder)}
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <section className="page-list" aria-label="Saved pages">
        {loading && <p className="muted">Loading your pocket…</p>}

        {!loading && pages.length === 0 && (
          <div className="empty">
            <p>Nothing saved yet.</p>
            <p className="muted">
              Right-click any page and choose <strong>Save to Pocket</strong>.
            </p>
          </div>
        )}

        {!loading && pages.length > 0 && visiblePages.length === 0 && (
          <p className="muted">No pages match this filter.</p>
        )}

        {visiblePages.map((page) => (
          <PageCard
            key={page.id}
            page={page}
            categories={categories}
            busy={busyPageId === page.id}
            onRecategorise={handleRecategorise}
            onSaveDetails={handleSaveDetails}
            onDelete={handleDelete}
            showSync={connection !== null}
            onTagClick={setActiveTag}
          />
        ))}
      </section>

      <section className="new-category" aria-labelledby="new-category-title">
        <h2 id="new-category-title">Categories</h2>
        <form className="new-category-form" onSubmit={(event) => void handleAddCategory(event)}>
          <label className="sr-only" htmlFor="new-category">
            New category name
          </label>
          <input
            id="new-category"
            value={newCategory}
            maxLength={40}
            onChange={(event) => setNewCategory(event.target.value)}
            placeholder="e.g. Weekend cooking"
          />
          <button type="submit" disabled={addingCategory || !newCategory.trim()}>
            {addingCategory ? "Adding…" : "Add"}
          </button>
        </form>

        {/* Rename/delete controls for the user's custom categories. */}
        <CategoryManager
          categories={categories}
          pageCountByCategory={categoryCounts}
          onRename={handleRenameCategory}
          onDelete={handleDeleteCategory}
        />
      </section>
    </main>
  );
}
