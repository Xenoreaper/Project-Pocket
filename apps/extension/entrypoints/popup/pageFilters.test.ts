/**
 * Unit tests for the pure popup list helpers (no React, no browser API).
 */
import { describe, expect, it } from "vitest";
import type { SavedPage } from "@project-pocket/shared";
import { collectTags, filterPages, sortPages } from "./pageFilters";

/** Build a minimal page; only the fields the helpers read matter. */
function page(title: string, savedAt: string, tags: string[] = []): SavedPage {
  return {
    id: title,
    title,
    savedAt,
    tags,
    category: "recipes",
    url: "https://x.test",
    note: "",
  } as unknown as SavedPage;
}

describe("pageFilters", () => {
  it("collectTags merges spellings that differ only in case and sorts", () => {
    const tags = collectTags([page("a", "1", ["Zeta", "quick"]), page("b", "2", ["QUICK"])]);
    expect(tags).toEqual(["quick", "Zeta"]);
    expect(collectTags([])).toEqual([]);
  });

  it("filterPages matches tags case-insensitively and combines with search", () => {
    const pages = [page("Soup", "1", ["Quick"]), page("Pie", "2", ["quick", "sweet"])];
    const base = { category: "all" as const, search: "" };
    expect(filterPages(pages, { ...base, tag: "QUICK" })).toHaveLength(2);
    expect(
      filterPages(pages, { ...base, tag: "quick", search: "pie" }).map((p) => p.title),
    ).toEqual(["Pie"]);
    expect(filterPages(pages, { ...base, tag: null })).toHaveLength(2);
  });

  it("sortPages sorts a copy and keeps ties in order", () => {
    const pages = [page("b", "2"), page("a", "2"), page("c", "1")];
    expect(sortPages(pages, "newest").map((p) => p.id)).toEqual(["b", "a", "c"]);
    expect(sortPages(pages, "oldest").map((p) => p.id)).toEqual(["c", "b", "a"]);
    expect(sortPages(pages, "title").map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(pages.map((p) => p.id)).toEqual(["b", "a", "c"]);
  });
});
