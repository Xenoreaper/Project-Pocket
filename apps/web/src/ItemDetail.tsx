/**
 * The detail view of one synced page: its metadata (title, source link, site,
 * category, tags, note, saved date) and, below, the recipe the server
 * extracted from it.
 *
 * The metadata comes from the list item that was clicked, so it shows at once.
 * Only the recipe needs a request (`GET /api/items/{id}/recipe`); while that
 * loads, fails or finds nothing, the metadata stays visible. "Edit" opens the form
 * (`ItemEditor`) for the recipe, tags and note; a saved recipe counts as confirmed.
 * The status badge lives in the list (`ExtractionBadge`), not here. Below a loaded recipe the
 * export buttons (`ExportActions`) are the same as in the list. "Delete" removes the page
 * from the server after an in-page confirmation (no `window.confirm`) and returns to the list.
 */
import type { Recipe, SyncedItem } from "@project-pocket/shared/api";
import { useEffect, useRef, useState } from "react";
import ExportActions from "./ExportActions";
import ItemEditor from "./ItemEditor";
import { formatDate, formatDuration, safeHref, siteOf } from "./itemFormat";
import {
  ApiError,
  AuthExpiredError,
  deleteItem,
  fetchRecipe,
  requestExtraction,
} from "./pocketApi";

interface ItemDetailProps {
  /** The item that was opened in the list. */
  item: SyncedItem;
  /** Returns a valid token (renewing it if needed); throws AuthExpiredError. */
  getToken: () => Promise<string>;
  /** Called when the login is no longer valid; the parent shows the login. */
  onExpired: (message: string) => void;
  /** Called by the Back button; the parent shows the list again. */
  onBack: () => void;
}

/** UI state of the recipe request. */
type RecipeState =
  | { status: "loading" }
  // `extraction` is "ok" (extracted by the server) or "done" (edited by the user).
  | { status: "recipe"; recipe: Recipe; extraction: string }
  // The server answered, but there is no recipe. `extraction` is the API's status
  // (null = never extracted), `reason` its `error` text, if any.
  | { status: "none"; extraction: string | null; reason: string | null }
  | { status: "error"; message: string };

/** Heading and value pairs of a recipe's yield and times, skipping missing ones. */
function recipeFacts(recipe: Recipe): [string, string][] {
  const facts: [string, string | null][] = [
    ["Yield", recipe.recipeYield],
    ["Prep time", recipe.prepTime ? formatDuration(recipe.prepTime) : null],
    ["Cook time", recipe.cookTime ? formatDuration(recipe.cookTime) : null],
    ["Total time", recipe.totalTime ? formatDuration(recipe.totalTime) : null],
  ];
  return facts.filter((fact): fact is [string, string] => fact[1] !== null && fact[1] !== "");
}

/**
 * The recipe part of the detail view.
 *
 * Steps keep their optional section headings (e.g. "For the sauce"): a
 * heading is printed whenever the section changes. The numbering follows
 * the step order across sections.
 */
function RecipeSection({ recipe }: { recipe: Recipe }) {
  const image = recipe.image ? safeHref(recipe.image) : null;
  const facts = recipeFacts(recipe);
  return (
    <section className="recipe" aria-label="Recipe">
      <h3>{recipe.name}</h3>
      {/* The image sits on a third-party site: send no Referer and load it lazily. */}
      {image && (
        <img
          className="recipe-image"
          src={image}
          alt={recipe.name}
          referrerPolicy="no-referrer"
          loading="lazy"
        />
      )}
      {recipe.description && <p>{recipe.description}</p>}
      {facts.length > 0 && (
        <dl className="facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <h4>Ingredients</h4>
      <ul className="ingredients">
        {recipe.ingredients.map((ingredient, index) => (
          // Ingredients may repeat, so the index is part of the key.
          <li key={`${index}-${ingredient}`}>{ingredient}</li>
        ))}
      </ul>
      <h4>Steps</h4>
      <ol className="steps">
        {recipe.steps.map((step, index) => (
          <li key={`${index}-${step.text}`}>
            {/* Print a section heading when it differs from the previous step's. */}
            {step.section && step.section !== recipe.steps[index - 1]?.section && (
              <strong className="step-section">{step.section}</strong>
            )}
            {step.text}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Detail view of one item, with its recipe. */
export default function ItemDetail({
  item: openedItem,
  getToken,
  onExpired,
  onBack,
}: ItemDetailProps) {
  // The opened item, kept in state so a saved edit (tags, note) shows at once. A
  // different item resets it, because the parent mounts a new detail view for it.
  const [item, setItem] = useState<SyncedItem>(openedItem);
  const [state, setState] = useState<RecipeState>({ status: "loading" });
  // True while the edit form is open.
  const [editing, setEditing] = useState(false);
  // True while the "discard your edit?" question is shown.
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // True while the "delete this page?" question is shown.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // True while the DELETE request runs (disables the buttons against double clicks).
  const [deleting, setDeleting] = useState(false);
  // Why the delete failed, shown with role="alert"; null = no error.
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Focus handling: the safe "Keep it" button gets focus when the question opens,
  // and the "Delete" button gets it back when the question is closed again.
  const keepButtonRef = useRef<HTMLButtonElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  // Incrementing this re-runs the effect: the Retry button.
  const [attempt, setAttempt] = useState(0);
  // Focus targets. The heading gets focus when the view opens (the list's button that
  // was activated is gone, so focus would otherwise fall back to the top of the page);
  // the Edit button gets it back when the form closes.
  const heading = useRef<HTMLHeadingElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);

  // Empty dependency list = once, when the view opens.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  // When the edit form closes (Save or Cancel), its buttons vanish: put focus on "Edit",
  // or on the heading if Edit is hidden right now (the recipe is reloading).
  useEffect(() => {
    if (wasEditing.current && !editing) (editButton.current ?? heading.current)?.focus();
    wasEditing.current = editing;
  }, [editing]);

  // Load the recipe whenever another item is opened or Retry is pressed.
  useEffect(() => {
    // `cancelled` drops the answer of an outdated request (Back, unmount).
    let cancelled = false;
    getToken()
      .then((token) => fetchRecipe(token, item.id))
      .then((response) => {
        if (cancelled) return;
        // "failed", "not_applicable", "pending" and null carry no recipe.
        setState(
          // "ok" (extracted) and "done" (edited by the user) carry a recipe.
          (response.status === "ok" || response.status === "done") && response.recipe
            ? { status: "recipe", recipe: response.recipe, extraction: response.status }
            : { status: "none", extraction: response.status, reason: response.error },
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof AuthExpiredError) {
          onExpired(error.message);
          return;
        }
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Could not load the recipe.",
        });
      });
    return () => {
      cancelled = true;
    };
    // `getToken` and `onExpired` come from the parent and may change identity
    // on every render; reloading for that would loop. Only the item/attempt reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, attempt]);

  /** Load the recipe again after an error (or to check whether a pending one is done). */
  function retry() {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }

  /**
   * "Try again" for a failed extraction: ask the server to queue the item once
   * more, then reload; the view then shows "Extracting…" until the worker is done.
   */
  function extractAgain(discardEdit = false) {
    setConfirmingDiscard(false);
    setState({ status: "loading" });
    getToken()
      .then((token) => requestExtraction(token, item.id, discardEdit))
      .then(() => setAttempt((value) => value + 1))
      .catch((error: unknown) => {
        if (error instanceof AuthExpiredError) {
          onExpired(error.message);
          return;
        }
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Could not queue the extraction.",
        });
      });
  }

  /** The recipe was stored (status "done"): load it again and show the new status. */
  function recipeSaved() {
    setItem((current) => ({ ...current, extractionStatus: "done" }));
    retry();
  }

  /** Everything was saved: show the new tags and note and close the form. */
  function saved(updated: SyncedItem) {
    // `updated` is the PATCH answer or the item as it was; keep the "done" status either way.
    setItem((current) => ({ ...updated, extractionStatus: current.extractionStatus }));
    setEditing(false);
  }

  // Move focus into the question when it opens (keyboard and screen-reader users
  // would otherwise stay on a button that has just disappeared).
  useEffect(() => {
    if (confirmingDelete) keepButtonRef.current?.focus();
  }, [confirmingDelete]);

  /** Close the question without deleting and give focus back to "Delete". */
  function cancelDelete() {
    setConfirmingDelete(false);
    setDeleteError(null);
    // The Delete button is rendered again after this state change; focus it afterwards.
    setTimeout(() => deleteButtonRef.current?.focus(), 0);
  }

  /**
   * Delete the page on the server, then go back to the list (which reloads and so
   * no longer shows it). A 404 means it is already gone, which is what we wanted.
   */
  function confirmDelete() {
    setDeleting(true);
    setDeleteError(null);
    getToken()
      .then((token) => deleteItem(token, item.id))
      .then(onBack)
      .catch((error: unknown) => {
        if (error instanceof AuthExpiredError) {
          onExpired(error.message);
          return;
        }
        if (error instanceof ApiError && error.status === 404) {
          onBack();
          return;
        }
        setDeleting(false);
        setDeleteError(error instanceof Error ? error.message : "Could not delete the page.");
      });
  }

  const href = safeHref(item.url);
  // The recipe the form starts from: the loaded one, or none (failed page, create by hand).
  const editableRecipe = state.status === "recipe" ? state.recipe : null;
  // Edit is offered once we know what the server has (not while loading or after an error).
  const canEdit = !editing && (state.status === "recipe" || state.status === "none");

  return (
    <article className="detail">
      <button type="button" className="btn-secondary" onClick={onBack}>
        Back to the list
      </button>

      <section className="card">
        <h2 tabIndex={-1} ref={heading}>
          {item.title}
        </h2>
        <p className="muted">
          {siteOf(item)} · saved {formatDate(item.savedAt)}
        </p>
        {href ? (
          <p>
            <a href={href} target="_blank" rel="noopener noreferrer">
              Open the original page
            </a>
          </p>
        ) : (
          <p className="muted">The address of this page cannot be opened safely.</p>
        )}
        {canEdit && (
          <button
            type="button"
            className="btn-primary"
            ref={editButton}
            onClick={() => setEditing(true)}
          >
            Edit
          </button>
        )}{" "}
        {/* Hidden while editing: deleting would drop the unsaved form without asking. */}
        {!confirmingDelete && !editing && (
          <button
            ref={deleteButtonRef}
            type="button"
            className="btn-secondary"
            onClick={() => setConfirmingDelete(true)}
          >
            Delete
          </button>
        )}
        {confirmingDelete && (
          <div role="alertdialog" aria-label="Delete this page?">
            <p className="error">
              This removes the page and its recipe from your pocket on the server. The browser
              extension keeps its own copy: if it still has the page and you change it there, it may
              upload the page again. Delete it in the extension too if you want it gone.
            </p>
            {deleteError && (
              <p className="error" role="alert">
                {deleteError}
              </p>
            )}
            <button
              type="button"
              className="btn-danger"
              disabled={deleting}
              onClick={confirmDelete}
            >
              Yes, delete this page
            </button>{" "}
            <button
              ref={keepButtonRef}
              type="button"
              className="btn-secondary"
              disabled={deleting}
              onClick={cancelDelete}
            >
              Keep it
            </button>
          </div>
        )}
        <ul className="chips">
          <li>{item.categoryLabel}</li>
          {item.tags.map((tag) => (
            <li key={tag} className="tag">
              {tag}
            </li>
          ))}
        </ul>
        {item.note && (
          <>
            <h4>Note</h4>
            <p className="note">{item.note}</p>
          </>
        )}
      </section>

      {editing && (
        <ItemEditor
          item={item}
          recipe={editableRecipe}
          getToken={getToken}
          onExpired={onExpired}
          onRecipeSaved={recipeSaved}
          onSaved={saved}
          onCancel={() => setEditing(false)}
        />
      )}

      <section className="card">
        {/* role="status": a polite live region, so screen readers announce the loading text. */}
        {state.status === "loading" && (
          <p className="muted" role="status">
            Loading the recipe…
          </p>
        )}
        {state.status === "error" && (
          <>
            <p className="error" role="alert">
              {state.message}
            </p>
            <button type="button" className="btn-secondary" onClick={retry}>
              Retry
            </button>
          </>
        )}
        {state.status === "none" && state.extraction === "pending" && (
          <>
            <p className="muted" role="status">
              The recipe is being extracted in the background.
            </p>
            <button type="button" className="btn-secondary" onClick={retry}>
              Check again
            </button>
          </>
        )}
        {state.status === "none" && state.extraction !== "pending" && (
          <>
            <p className="muted">
              No recipe data found on this page. The page may not contain a recipe in a format
              Pocket can read.
            </p>
            {/* null = synced before extraction existed (the list shows "Not extracted yet"). */}
            {state.extraction === null && (
              <p className="muted">It has not been extracted yet. Save the page again and sync.</p>
            )}
            {/* Why it failed (the server's short reason); the status badge lives in the list. */}
            {state.extraction === "failed" && state.reason && (
              <p className="muted">Reason: {state.reason}</p>
            )}
            {state.extraction === "failed" && (
              <button type="button" className="btn-secondary" onClick={() => extractAgain()}>
                Try again
              </button>
            )}
          </>
        )}
        {state.status === "recipe" && <RecipeSection recipe={state.recipe} />}
        {/* A loaded recipe has status "ok" or "done", so it can always be exported. */}
        {state.status === "recipe" && (
          <ExportActions item={item} getToken={getToken} onExpired={onExpired} />
        )}
        {/* Re-extracting would replace the user's edit, so it needs a confirmation first. */}
        {state.status === "recipe" && state.extraction === "done" && !confirmingDiscard && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setConfirmingDiscard(true)}
          >
            Extract again from the page
          </button>
        )}
        {confirmingDiscard && (
          /* `role="alertdialog"` announces the question at once. Focus goes to the safe answer
             ("Keep my edit"); it is not trapped because the dialog is inline. */
          <div role="alertdialog" aria-label="Discard your edit?">
            <p className="error">
              This replaces your edited recipe with a fresh extraction from the saved page. Your
              changes to the recipe are lost.
            </p>
            <button type="button" className="btn-danger" onClick={() => extractAgain(true)}>
              Yes, discard my edit
            </button>{" "}
            <button
              type="button"
              className="btn-secondary"
              autoFocus
              onClick={() => setConfirmingDiscard(false)}
            >
              Keep my edit
            </button>
          </div>
        )}
      </section>
    </article>
  );
}
