/**
 * The detail view of one synced page: its metadata (title, source link, site,
 * category, tags, note, saved date) and, below, the recipe the server
 * extracted from it.
 *
 * The metadata comes from the list item that was clicked, so it shows at once.
 * Only the recipe needs a request (`GET /api/items/{id}/recipe`); while that
 * loads, fails or finds nothing, the metadata stays visible. "Edit" opens the form
 * (`ItemEditor`) for the recipe, tags and note; a saved recipe counts as confirmed.
 */
import type { Recipe, SyncedItem } from "@project-pocket/shared/api";
import { useEffect, useState } from "react";
import ItemEditor from "./ItemEditor";
import { formatDate, formatDuration, recipeProblems, safeHref, siteOf } from "./itemFormat";
import { AuthExpiredError, fetchRecipe, requestExtraction } from "./pocketApi";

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

/**
 * The status badge in the header: says whether a recipe was extracted, what
 * is missing and who extracted it. The state is always written as text, so it
 * does not depend on the colour (accessibility).
 *
 * Renders nothing while the recipe loads or the request failed (then the
 * extraction state is unknown).
 */
function ExtractionBadge({ state }: { state: RecipeState }) {
  if (state.status === "loading" || state.status === "error") return null;

  if (state.status === "none") {
    // "pending" = the server is extracting it in the background right now.
    if (state.extraction === "pending") {
      return (
        <div className="status-badge-box">
          <span className="status-badge status-blue">Extracting…</span>
          <p className="status-detail">The server is reading this page. Check again in a moment.</p>
        </div>
      );
    }
    // null = synced before extraction existed; anything else = no usable recipe.
    if (state.extraction === null) {
      return (
        <div className="status-badge-box">
          <span className="status-badge status-grey">Not extracted yet</span>
          <p className="status-detail">Save the page again and sync to extract it.</p>
        </div>
      );
    }
    return (
      <div className="status-badge-box">
        <span className="status-badge status-red">No recipe</span>
        {state.reason && <p className="status-detail">{state.reason}</p>}
      </div>
    );
  }

  // "done" = the user edited and so confirmed the recipe (ADR 0009): always green, text first.
  if (state.extraction === "done") {
    return (
      <div className="status-badge-box">
        <span className="status-badge status-green">Confirmed</span>
        <span className="status-source">Edited by you</span>
      </div>
    );
  }
  const problems = recipeProblems(state.recipe);
  // "llm" = guessed by the AI fallback, "script" = read from the page's own data.
  const source = state.recipe.source === "llm" ? "Extracted by AI" : "From page data";
  return (
    <div className="status-badge-box">
      {problems.length > 0 ? (
        <>
          <span className="status-badge status-yellow">Incomplete recipe</span>
          <ul className="status-detail">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </>
      ) : (
        <span className="status-badge status-green">Complete</span>
      )}
      <span className="status-source">{source}</span>
    </div>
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
  // Incrementing this re-runs the effect: the Retry button.
  const [attempt, setAttempt] = useState(0);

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
   * more, then reload; the badge then shows "Extracting…" until the worker is done.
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

  const href = safeHref(item.url);
  // The recipe the form starts from: the loaded one, or none (failed page, create by hand).
  const editableRecipe = state.status === "recipe" ? state.recipe : null;
  // Edit is offered once we know what the server has (not while loading or after an error).
  const canEdit = !editing && (state.status === "recipe" || state.status === "none");

  return (
    <article className="detail">
      <button type="button" className="secondary" onClick={onBack}>
        Back to the list
      </button>

      <section className="card">
        <div className="detail-header">
          <h2>{item.title}</h2>
          <ExtractionBadge state={state} />
        </div>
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
          <button type="button" className="secondary" onClick={() => setEditing(true)}>
            Edit
          </button>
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
        {state.status === "loading" && <p className="muted">Loading the recipe…</p>}
        {state.status === "error" && (
          <>
            <p className="error" role="alert">
              {state.message}
            </p>
            <button type="button" onClick={retry}>
              Retry
            </button>
          </>
        )}
        {state.status === "none" && state.extraction === "pending" && (
          <>
            <p className="muted">The recipe is being extracted in the background.</p>
            <button type="button" className="secondary" onClick={retry}>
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
            {state.extraction === "failed" && (
              <button type="button" className="secondary" onClick={() => extractAgain()}>
                Try again
              </button>
            )}
          </>
        )}
        {state.status === "recipe" && <RecipeSection recipe={state.recipe} />}
        {/* Re-extracting would replace the user's edit, so it needs a confirmation first. */}
        {state.status === "recipe" && state.extraction === "done" && !confirmingDiscard && (
          <button type="button" className="secondary" onClick={() => setConfirmingDiscard(true)}>
            Extract again from the page
          </button>
        )}
        {confirmingDiscard && (
          <div role="alertdialog" aria-label="Discard your edit?">
            <p className="error">
              This replaces your edited recipe with a fresh extraction from the saved page. Your
              changes to the recipe are lost.
            </p>
            <button type="button" onClick={() => extractAgain(true)}>
              Yes, discard my edit
            </button>{" "}
            <button type="button" className="secondary" onClick={() => setConfirmingDiscard(false)}>
              Keep my edit
            </button>
          </div>
        )}
      </section>
    </article>
  );
}
