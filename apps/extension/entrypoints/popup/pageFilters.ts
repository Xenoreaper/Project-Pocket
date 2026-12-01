/**
 * Pure helpers for the popup list: filtering by category / tag / search text
 * and sorting. They are plain functions (no React, no browser API) so `App`
 * stays small and they are easy to reason about.
 */
import type { CategoryId, SavedPage } from "@project-pocket/shared";

/** Filter value that matches every category. */
export const ALL_CATEGORIES = "all" as const;
export type CategoryFilter = typeof ALL_CATEGORIES | CategoryId;

/** The sort orders offered in the popup. */
export type SortOrder = "newest" | "oldest" | "title";

/** Labels for the sort select, in display order. */
export const SORT_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "title", label: "Title A–Z" },
];

/** The filters the user can combine; `tag: null` and an empty `search` mean "off". */
export interface ListFilters {
  category: CategoryFilter;
  /** One tag, compared case-insensitively. `null` = no tag filter. */
  tag: string | null;
  search: string;
}

/**
 * List every tag used by the pages, once per case-insensitive spelling.
 * The first spelling seen wins for display; the result is sorted A-Z.
 */
export function collectTags(pages: readonly SavedPage[]): string[] {
  const byKey = new Map<string, string>();
  for (const page of pages) {
    for (const tag of page.tags) {
      // Lower-case key: "Quick" and "quick" count as the same tag.
      if (!byKey.has(tag.toLowerCase())) {
        byKey.set(tag.toLowerCase(), tag);
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}

/** Keep the pages that match category AND tag AND search (all must hold). */
export function filterPages(pages: readonly SavedPage[], filters: ListFilters): SavedPage[] {
  const query = filters.search.trim().toLowerCase();
  const tag = filters.tag?.toLowerCase() ?? null;
  return pages.filter((page) => {
    if (filters.category !== ALL_CATEGORIES && page.category !== filters.category) {
      return false;
    }
    if (tag !== null && !page.tags.some((pageTag) => pageTag.toLowerCase() === tag)) {
      return false;
    }
    if (!query) {
      return true;
    }
    return [page.title, page.url, page.note, ...page.tags].some((value) =>
      value.toLowerCase().includes(query),
    );
  });
}

/** Compare two ISO timestamps; plain `<` on same-format ISO strings is chronological. */
function compareIso(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Return a sorted copy (the input is never mutated; React state must not be).
 * `savedAt` is an ISO timestamp, so comparing the strings sorts by time.
 * Ties keep their original order because `Array.prototype.sort` is stable.
 */
export function sortPages(pages: readonly SavedPage[], order: SortOrder): SavedPage[] {
  const copy = [...pages];
  switch (order) {
    case "oldest":
      return copy.sort((a, b) => compareIso(a.savedAt, b.savedAt));
    case "title":
      // `sensitivity: "base"` ignores case and accents: "apple" sorts with "Apple".
      return copy.sort((a, b) =>
        a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
      );
    default:
      return copy.sort((a, b) => compareIso(b.savedAt, a.savedAt));
  }
}
