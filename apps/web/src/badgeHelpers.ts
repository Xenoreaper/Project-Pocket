/**
 * Plain helpers and constants of the extraction status badge.
 *
 * Kept apart from `ExtractionBadge.tsx` so that file exports only its component
 * (ESLint rule `react-refresh/only-export-components`, needed for fast refresh).
 */
import type { RecipeSourceKind, SyncedItem } from "@project-pocket/shared/api";

/** Longest reason shown in the card; the full text stays in the `title` tooltip. */
export const MAX_REASON_CHARS = 80;

/** Readable text for the backend's problem codes (see backend/app/extraction/summary.py). */
export const PROBLEM_TEXT: Record<string, string> = {
  no_steps: "No instructions",
  no_ingredients: "No ingredients",
  missing_amounts: "Some ingredients have no amount",
};

/** Label of the recipe's origin: the AI fallback, the page's own data, or the user. */
export const SOURCE_TEXT: Record<RecipeSourceKind, string> = {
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
