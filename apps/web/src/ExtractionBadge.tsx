/**
 * The extraction status badge of one list entry (issue #50).
 *
 * It tells the user at a glance whether a saved page has a recipe, what is
 * missing and who made it. All facts come from the list response itself
 * (`extractionStatus`, `recipeSource`, `recipeProblems`, `extractionError`), so
 * the list never has to load a recipe. The state is always written as text; the
 * colour only supports it (accessibility).
 */
import type { RecipeSourceKind, SyncedItem } from "@project-pocket/shared/api";

/** Longest reason shown in the card; the full text stays in the `title` tooltip. */
export const MAX_REASON_CHARS = 80;

/** Readable text for the backend's problem codes (see backend/app/extraction/summary.py). */
const PROBLEM_TEXT: Record<string, string> = {
  no_steps: "No instructions",
  no_ingredients: "No ingredients",
  missing_amounts: "Some ingredients have no amount",
};

/** Label of the recipe's origin: the AI fallback, the page's own data, or the user. */
const SOURCE_TEXT: Record<RecipeSourceKind, string> = {
  llm: "Extracted by AI",
  script: "From page data",
  manual: "Edited by you",
};

/** Cut a long text at `max` characters and add an ellipsis. */
export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Does this entry get a badge? Every status except "not_applicable" (and unknown ones) does. */
export function showsBadge(item: SyncedItem): boolean {
  const status = item.extractionStatus;
  return status === null || ["pending", "failed", "ok", "done"].includes(status);
}

/**
 * The badge for one list entry, or nothing for "not_applicable" (other categories
 * have no recipe, so there is nothing to flag).
 */
export default function ExtractionBadge({ item }: { item: SyncedItem }) {
  const status = item.extractionStatus;

  if (status === "pending") {
    return (
      <div className="item-badge">
        <span className="status-badge status-blue">Extracting…</span>
      </div>
    );
  }
  if (status === null) {
    return (
      <div className="item-badge">
        <span className="status-badge status-grey">Not extracted yet</span>
      </div>
    );
  }
  if (status === "failed") {
    const reason = item.extractionError;
    return (
      <div className="item-badge">
        <span className="status-badge status-red">No recipe</span>
        {/* The full reason can be long (it may name several failed steps): shorten it, keep it in the tooltip. */}
        {reason && (
          <span className="status-detail" title={reason}>
            {truncate(reason, MAX_REASON_CHARS)}
          </span>
        )}
      </div>
    );
  }
  if (status !== "ok" && status !== "done") return null;

  // "done" = the user edited and so confirmed the recipe (ADR 0009): always green.
  if (status === "done") {
    return (
      <div className="item-badge">
        <span className="status-badge status-green">Confirmed</span>
        <span className="status-source">{SOURCE_TEXT.manual}</span>
      </div>
    );
  }

  const problems = (item.recipeProblems ?? []).map((code) => PROBLEM_TEXT[code] ?? code);
  return (
    <div className="item-badge">
      {problems.length > 0 ? (
        <>
          <span className="status-badge status-yellow">Incomplete recipe</span>
          <span className="status-detail">{problems.join(" · ")}</span>
        </>
      ) : (
        <span className="status-badge status-green">Complete</span>
      )}
      {item.recipeSource && <span className="status-source">{SOURCE_TEXT[item.recipeSource]}</span>}
    </div>
  );
}
