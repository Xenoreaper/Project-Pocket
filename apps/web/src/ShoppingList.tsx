/**
 * Shopping list (issue #14): pick recipes in the item list, see their merged ingredients.
 *
 * Kept in its own file so `ItemList.tsx` only needs three small additions: the
 * `useShoppingSelection` hook (`useShoppingSelection.ts`), a `ShoppingCheckbox` on each recipe card and one
 * `ShoppingListBar` above the cards. The merging itself happens on the server
 * (`POST /api/shopping-list`, ADR 0011); this file only selects, shows, downloads
 * and copies.
 */
import type { ShoppingListResponse, SyncedItem } from "@project-pocket/shared/api";
import { useEffect, useRef, useState } from "react";
import type { ShoppingSelection } from "./useShoppingSelection";
import { saveBlob } from "./download";
import { AuthExpiredError, downloadShoppingListMarkdown, fetchShoppingList } from "./pocketApi";
import "./shopping-list.css";

/** The checkbox on one recipe card. Only shown for items that have a recipe. */
export function ShoppingCheckbox({
  item,
  selection,
}: {
  item: SyncedItem;
  selection: ShoppingSelection;
}) {
  return (
    <label className="shopping-select">
      <input
        type="checkbox"
        checked={selection.selected.has(item.id)}
        onChange={() => selection.toggle(item.id)}
        // The visible text is the same on every card, so the title tells them apart.
        aria-label={`Add to shopping list: ${item.title}`}
      />
      <span aria-hidden="true">Shopping list</span>
    </label>
  );
}

/** What the open panel shows. */
type PanelState =
  | { status: "loading" }
  // `ids` are the IDs the list was built from: download and copy use them, not the
  // current selection, so the file always matches what is on screen.
  | { status: "ok"; list: ShoppingListResponse; ids: string[] }
  | { status: "error"; message: string };

interface ShoppingListBarProps {
  selection: ShoppingSelection;
  /** Returns a valid token (renewing it if needed); throws AuthExpiredError. */
  getToken: () => Promise<string>;
  /** Called when the login is no longer valid; the parent shows the login. */
  onExpired: (message: string) => void;
}

/**
 * CSS classes that show ingredient groups (#57, ADR 0011): lines of one group are
 * consecutive and carry the same `group`. A group of several lines gets a bar on the left
 * ("shopping-grouped") and some space above its first line ("shopping-group-start"); a
 * single line looks as before. Same idea as the blank lines in the Markdown file.
 *
 * @param lines the lines of the list, in the order the server sent them
 * @param index position of the line to style
 * @returns the class names, or an empty string for a line that is alone in its group
 */
function groupClass(lines: ShoppingListResponse["lines"], index: number): string {
  // `?.` because the compiler treats every array access as possibly undefined.
  const group = lines[index]?.group;
  const sameAsPrevious = lines[index - 1]?.group === group;
  const sameAsNext = lines[index + 1]?.group === group;
  if (!sameAsPrevious && !sameAsNext) return "";
  return sameAsPrevious ? "shopping-grouped" : "shopping-grouped shopping-group-start";
}

/** Text of a reason in the "skipped" note. */
const SKIP_TEXT = { no_recipe: "has no recipe", not_found: "was not found" } as const;

/**
 * The "Shopping list (n)" button and, once pressed, the merged list.
 *
 * Renders nothing while no recipe is selected. The panel is an ordinary section above
 * the cards, not a modal dialog: it needs no focus trap, scrolls with the page and works
 * on a phone. The list is requested again whenever the button is pressed, so it always
 * matches the current selection.
 */
export function ShoppingListBar({ selection, getToken, onExpired }: ShoppingListBarProps) {
  const [panel, setPanel] = useState<PanelState | null>(null);
  // One line of feedback for download and copy ("Copied.").
  const [notice, setNotice] = useState<{ message: string; isError: boolean } | null>(null);
  const ids = [...selection.selected];
  const resultHeading = useRef<HTMLHeadingElement>(null);

  // When the merged list has arrived (`panel` is a new object each time), move focus
  // to its heading. Not for loading/error: those are announced by their live regions.
  useEffect(() => {
    if (panel?.status === "ok") resultHeading.current?.focus();
  }, [panel]);

  /** Run a request; a 401 ends the session, other errors become a message. */
  async function guarded<T>(action: (token: string) => Promise<T>): Promise<T | undefined> {
    try {
      return await action(await getToken());
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        onExpired(error.message);
        return undefined;
      }
      throw error;
    }
  }

  /** Ask the server for the merged list and show it. */
  async function open() {
    setPanel({ status: "loading" });
    setNotice(null);
    try {
      const list = await guarded((token) => fetchShoppingList(token, ids));
      if (list) setPanel({ status: "ok", list, ids });
    } catch (error) {
      setPanel({
        status: "error",
        message: error instanceof Error ? error.message : "Could not build the shopping list.",
      });
    }
  }

  /** Download the checklist as a Markdown file. */
  async function download(listedIds: string[]) {
    try {
      const file = await guarded((token) => downloadShoppingListMarkdown(token, listedIds));
      if (!file) return;
      saveBlob(file.blob, file.filename);
      setNotice({ message: "Markdown file downloaded.", isError: false });
    } catch (error) {
      setNotice({
        message: error instanceof Error ? error.message : "The download failed.",
        isError: true,
      });
    }
  }

  /**
   * Copy the checklist to the clipboard.
   *
   * The text is the same Markdown the download contains (one source of truth). Writing
   * to the clipboard needs a secure context (HTTPS or localhost) and a user click, which
   * this is; the browser may still refuse, so the failure is shown.
   */
  async function copy(listedIds: string[]) {
    try {
      const file = await guarded((token) => downloadShoppingListMarkdown(token, listedIds));
      if (!file) return;
      await navigator.clipboard.writeText(await file.blob.text());
      setNotice({ message: "Copied to the clipboard.", isError: false });
    } catch (error) {
      setNotice({
        message: error instanceof Error ? error.message : "Copying failed.",
        isError: true,
      });
    }
  }

  if (ids.length === 0 && panel === null) return null;

  return (
    <section className="card shopping-bar" aria-label="Shopping list">
      <div className="actions">
        {/* Primary action of the bar; the other buttons are secondary (#51 button variants). */}
        <button
          type="button"
          className="btn-primary"
          disabled={ids.length === 0 || panel?.status === "loading"}
          onClick={() => void open()}
        >
          Shopping list ({ids.length})
        </button>
        {/* Never disabled: it is also how the user closes the panel after unticking everything. */}
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            selection.clear();
            setPanel(null);
            setNotice(null);
          }}
        >
          Clear selection
        </button>
      </div>
      {panel?.status === "loading" && (
        <p className="muted" role="status">
          Building the list…
        </p>
      )}
      {panel?.status === "error" && (
        <p className="error" role="alert">
          {panel.message}
        </p>
      )}
      {panel?.status === "ok" && (
        <div className="shopping-result">
          {/* Focus lands here when the list appears, so a keyboard or screen reader user
              starts reading the result (tabIndex -1: focusable by code, not by Tab). */}
          <h3 tabIndex={-1} ref={resultHeading}>
            Shopping list
          </h3>
          {panel.list.lines.length === 0 ? (
            <p className="muted">
              None of the selected pages has a recipe, so there is nothing to buy. Tick other
              recipes and press the button again.
            </p>
          ) : (
            <>
              <ul className="shopping-lines">
                {panel.list.lines.map((line, index, all) => (
                  <li key={index} className={groupClass(all, index)}>
                    <span>{line.text}</span>
                    {/* Where the line came from: matters when amounts were added up. */}
                    <span className="muted"> ({line.sources.join(", ")})</span>
                  </li>
                ))}
              </ul>
              <div className="actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void download(panel.ids)}
                >
                  Download as Markdown
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void copy(panel.ids)}
                >
                  Copy
                </button>
              </div>
            </>
          )}
          {panel.list.skipped.length > 0 && (
            <p className="muted">
              Skipped {panel.list.skipped.length}:{" "}
              {[...new Set(panel.list.skipped.map((entry) => SKIP_TEXT[entry.reason]))].join(", ")}.
            </p>
          )}
          {/* A polite live region: screen readers announce "Copied" without moving focus. */}
          {notice && (
            <p
              className={notice.isError ? "error" : "muted"}
              role={notice.isError ? "alert" : "status"}
            >
              {notice.message}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
