/**
 * Management controls for the custom categories, shown at the bottom of the
 * popup under the "New category" form.
 *
 * The component lists every custom category with two actions:
 * - Rename: an inline text field with Save/Cancel. The storage layer keeps
 *   the category's ID, so pages, chips and the context menu follow for free.
 * - Delete: an inline form that says how many pages use the category and asks
 *   where to move them (default "Other"), then a confirm button performs the
 *   deletion. This inline form *is* the confirmation — no `window.confirm`.
 *
 * Accessibility details:
 * - opening a form moves focus into it (`autoFocus`), and closing it hands
 *   focus back to the row's "Rename" button, or to the list when the row is
 *   gone (the category was just deleted);
 * - failed writes are repeated inside the form (`role="alert"`) so screen
 *   reader users do not have to hunt for the banner at the top of the popup.
 *
 * Built-in categories are not listed at all: they cannot be renamed or
 * deleted, and the storage layer refuses them even if a caller tried.
 *
 * All writes go through the callbacks from `App`, which reload the shared
 * data and return the error message (`null` on success) so it can be shown
 * inline; `App` additionally shows it in its shared banner.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  isCustomCategoryId,
  type CategoryDefinition,
  type CategoryId,
} from "@project-pocket/shared";

/** Props passed down from `App`; all writes reload the shared popup data. */
interface CategoryManagerProps {
  /** All categories (built-ins first, custom sorted by label). */
  categories: CategoryDefinition[];
  /** Pages per category ID, used for the "n pages" hints on delete. */
  pageCountByCategory: Map<string, number>;
  /** Renames a category; resolves to an error message, or `null` on success. */
  onRename: (id: CategoryId, label: string) => Promise<string | null>;
  /** Deletes a category and moves its pages; error message, or `null`. */
  onDelete: (id: CategoryId, moveTo: CategoryId) => Promise<string | null>;
}

/** Render the rename/delete controls for every custom category. */
export default function CategoryManager({
  categories,
  pageCountByCategory,
  onRename,
  onDelete,
}: CategoryManagerProps) {
  // Which category is in inline-rename mode, and the text in its field.
  const [renamingId, setRenamingId] = useState<CategoryId | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  // Which category shows the delete form, and the chosen target category.
  const [deletingId, setDeletingId] = useState<CategoryId | null>(null);
  // "other" is a built-in, so it always exists — a safe default.
  const [moveTarget, setMoveTarget] = useState<CategoryId>("other");
  // Set while a write is in flight so the buttons cannot double-fire.
  const [busy, setBusy] = useState(false);
  // Message of the last failed rename/delete, shown inside the open form.
  const [formError, setFormError] = useState<string | null>(null);

  // Only custom categories are manageable; built-ins are silently skipped.
  const customCategories = categories.filter((category) => isCustomCategoryId(category.id));

  // The category behind an open form can disappear while the form is open —
  // deleted in another popup window, or its storage record removed. Instead
  // of resetting the state in an effect (extra render, cascading updates),
  // we *derive* the closed form at render time: the state value is simply
  // ignored until the next form replaces it. Same for `moveTarget`, which
  // falls back to the built-in "other" that always exists.
  const categoryExists = (id: CategoryId | null): boolean =>
    id !== null && categories.some((category) => category.id === id);
  const openRenamingId = categoryExists(renamingId) ? renamingId : null;
  const openDeletingId = categoryExists(deletingId) ? deletingId : null;
  const currentMoveTarget = categoryExists(moveTarget) ? moveTarget : "other";

  // One "Rename" button ref per row, so a closing form can hand focus back.
  const renameButtonRefs = useRef(new Map<CategoryId, HTMLButtonElement>());
  // The list itself is the focus fallback after a delete (the row is gone).
  // `tabIndex={-1}` below makes it focusable without joining the tab order.
  const listRef = useRef<HTMLUListElement>(null);
  // Set by `closeForms` and consumed by the focus effect below.
  const restoreFocusRef = useRef<CategoryId | null>(null);
  // Bumped by every `closeForms` call. The reload after a successful delete
  // can close the form through the stale-category effect *before* `closeForms`
  // runs; its state updates would then all be no-ops and the focus effect
  // below would not re-run. The counter changes regardless, so closing a form
  // always triggers exactly one focus restore.
  const [closeCount, setCloseCount] = useState(0);

  /**
   * Return keyboard focus after an inline form closes.
   *
   * Unmounting a form leaves focus nowhere, so keyboard users would be
   * stranded at the top of the document. We refocus the closed row's
   * "Rename" button, or the list when the row is gone (the category was
   * just deleted; its map entry is removed when the row unmounts).
   *
   * This must run as an effect rather than in the click handler: the button
   * we want to focus only exists after React has applied the state updates
   * from `closeForms`. The guards use the derived `open*` values so that a
   * form closed by a vanished category (see above) also counts as closed.
   */
  useEffect(() => {
    // A form is still open — nothing to restore yet.
    if (openRenamingId !== null || openDeletingId !== null) {
      return;
    }
    const closedId = restoreFocusRef.current;
    if (closedId === null) {
      return;
    }
    restoreFocusRef.current = null;
    const rowExists = categories.some((category) => category.id === closedId);
    (rowExists ? renameButtonRefs.current.get(closedId) : listRef.current)?.focus();
  }, [categories, closeCount, openDeletingId, openRenamingId]);

  /** Leave whichever inline form is open; `closedId` gets keyboard focus back. */
  function closeForms(closedId: CategoryId): void {
    // The focus effect above reads this after the re-render.
    restoreFocusRef.current = closedId;
    // Always changes, so the effect re-runs even if every other value is
    // already at its closed-form default (see the comment on `closeCount`).
    setCloseCount((count) => count + 1);
    setRenamingId(null);
    setRenameDraft("");
    setDeletingId(null);
    setFormError(null);
  }

  /** Submit the rename field; stay in edit mode if storage rejected the name. */
  async function handleRenameSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    // `openRenamingId` (not the raw state) so a vanished category is a no-op.
    if (openRenamingId === null || busy) {
      return;
    }
    setBusy(true);
    // `null` means success; otherwise the message is shown inside the form.
    const failure = await onRename(openRenamingId, renameDraft);
    setBusy(false);
    if (failure === null) {
      closeForms(openRenamingId);
    } else {
      setFormError(failure);
    }
  }

  /** Confirm the delete form; keep it open if storage rejected the delete. */
  async function handleDeleteSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    // `openDeletingId` (not the raw state) so a vanished category is a no-op.
    if (openDeletingId === null || busy) {
      return;
    }
    setBusy(true);
    // `currentMoveTarget` falls back to "other" if the chosen target category
    // disappeared in the meantime.
    const failure = await onDelete(openDeletingId, currentMoveTarget);
    setBusy(false);
    if (failure === null) {
      closeForms(openDeletingId);
    } else {
      setFormError(failure);
    }
  }

  // The list is rendered even when empty so that focus has a place to land
  // after the last custom category was deleted (see the focus effect). An
  // empty `<ul>` renders nothing visible; CSS collapses its margin.
  return (
    <ul className="category-manager" aria-label="Custom categories" tabIndex={-1} ref={listRef}>
      {customCategories.map((category) => {
        const pageCount = pageCountByCategory.get(category.id) ?? 0;

        if (openRenamingId === category.id) {
          return (
            <li key={category.id} className="category-row">
              <form
                className="category-edit-form"
                onSubmit={(event) => void handleRenameSubmit(event)}
                aria-label={`Rename ${category.label}`}
              >
                {/* Screen-reader label; the visible placeholder shows the example. */}
                <label className="sr-only" htmlFor={`rename-${category.id}`}>
                  New name for {category.label}
                </label>
                {/* `autoFocus` moves focus into the field when the form opens,
                    so keyboard users land in it instead of on <body>. */}
                <input
                  id={`rename-${category.id}`}
                  value={renameDraft}
                  maxLength={40}
                  autoFocus
                  onChange={(event) => setRenameDraft(event.target.value)}
                  placeholder="New name"
                />
                <div className="form-actions">
                  <button type="submit" disabled={busy || !renameDraft.trim()}>
                    {busy ? "Saving…" : "Save"}
                  </button>
                  <button type="button" onClick={() => closeForms(category.id)} disabled={busy}>
                    Cancel
                  </button>
                </div>
                {/* Inline repeat of the banner message, announced by the
                    screen reader without moving focus. */}
                {formError !== null && (
                  <p className="error" role="alert">
                    {formError}
                  </p>
                )}
              </form>
            </li>
          );
        }

        if (openDeletingId === category.id) {
          return (
            <li key={category.id} className="category-row">
              <form
                className="category-delete-form"
                onSubmit={(event) => void handleDeleteSubmit(event)}
                aria-label={`Delete ${category.label}`}
              >
                {/* Singular/plural so the confirmation reads naturally. */}
                <p className="form-hint">
                  {pageCount === 1
                    ? "1 page uses this category."
                    : `${pageCount} pages use this category.`}
                </p>
                <label className="field-label" htmlFor={`move-${category.id}`}>
                  Move its pages to
                </label>
                {/* See the rename form for `autoFocus`. */}
                <select
                  id={`move-${category.id}`}
                  value={currentMoveTarget}
                  autoFocus
                  onChange={(event) => setMoveTarget(event.target.value as CategoryId)}
                >
                  {categories
                    // The deleted category itself must not be a target.
                    .filter((target) => target.id !== category.id)
                    .map((target) => (
                      <option key={target.id} value={target.id}>
                        {target.label}
                      </option>
                    ))}
                </select>
                <div className="form-actions">
                  <button type="submit" className="danger" disabled={busy}>
                    {busy ? "Deleting…" : "Delete category"}
                  </button>
                  <button type="button" onClick={() => closeForms(category.id)} disabled={busy}>
                    Cancel
                  </button>
                </div>
                {/* Inline repeat of the banner message, announced by the
                    screen reader without moving focus. */}
                {formError !== null && (
                  <p className="error" role="alert">
                    {formError}
                  </p>
                )}
              </form>
            </li>
          );
        }

        return (
          <li key={category.id} className="category-row">
            <span className="category-row-label">
              {category.label}{" "}
              {/* The number alone is meaningless in a screen reader, so it is
                  hidden from assistive tech and spelled out separately. */}
              <span className="chip-count" aria-hidden="true">
                {pageCount}
              </span>
              <span className="sr-only">{pageCount === 1 ? "1 page" : `${pageCount} pages`}</span>
            </span>
            <span className="category-row-actions">
              <button
                type="button"
                ref={(node) => {
                  // Track one button per row for the focus restore. React
                  // calls this with `null` when the row unmounts; deleting
                  // the entry is how the focus effect notices a deleted row.
                  if (node) {
                    renameButtonRefs.current.set(category.id, node);
                  } else {
                    renameButtonRefs.current.delete(category.id);
                  }
                }}
                onClick={() => {
                  // Start from the current label so it is easy to tweak.
                  setRenameDraft(category.label);
                  setFormError(null);
                  setDeletingId(null);
                  setRenamingId(category.id);
                }}
              >
                Rename
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  // Reset to the default target; a previous delete may have
                  // left another category selected.
                  setMoveTarget("other");
                  setFormError(null);
                  setRenamingId(null);
                  setDeletingId(category.id);
                }}
              >
                Delete
              </button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
