/**
 * The filter bar above the list: search box, category, tag and sort selects,
 * and a "Reset" button.
 *
 * The bar owns no filter state. The current filters come from the parent
 * (`App`), and every change is reported with `onChange`; the parent then
 * reloads the list from the first page. Keeping the state in the parent is what
 * lets the filters survive a visit to the detail view.
 */
import type { ItemFacets } from "@project-pocket/shared/api";
import { hasFilters, type ItemQuery, type SortOrder } from "./pocketApi";

interface ItemFiltersProps {
  /** The filters that are applied right now. */
  filters: ItemQuery;
  /** Categories and tags to offer; null while they load or if loading failed. */
  facets: ItemFacets | null;
  /** Called with the complete new filters whenever the user changes one. */
  onChange: (next: ItemQuery) => void;
}

/** The sort orders with their labels, in the order of the select. */
const SORT_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "title", label: "Title A–Z" },
];

/** Filter bar of the item list. */
export default function ItemFilters({ filters, facets, onChange }: ItemFiltersProps) {
  // The currently chosen value is always an option, even if the facets have not
  // arrived (or no longer contain it), so the select never shows a wrong value.
  const categories = facets?.categories ?? [];
  const tags = facets?.tags ?? [];
  const categoryMissing =
    filters.category !== "" && !categories.some((entry) => entry.id === filters.category);
  const tagMissing =
    filters.tag !== "" && !tags.some((tag) => tag.toLowerCase() === filters.tag.toLowerCase());

  /** Apply the search text when the user presses Enter or the Search button. */
  function submitSearch(event: React.FormEvent<HTMLFormElement>) {
    // Without this the browser would reload the whole page.
    event.preventDefault();
    const text = new FormData(event.currentTarget).get("q");
    // A search of only spaces is no search.
    onChange({ ...filters, q: typeof text === "string" ? text.trim() : "" });
  }

  return (
    <section className="filters" aria-label="Search and filters">
      {/* `key` makes React build a fresh form (and so a fresh text field with the
          new `defaultValue`) whenever the applied search changes from outside,
          e.g. after "Reset". The field is uncontrolled: the browser keeps what the
          user types, and we read it once on submit. */}
      <form className="filters-search" role="search" key={filters.q} onSubmit={submitSearch}>
        <label>
          Search
          <input
            type="search"
            name="q"
            defaultValue={filters.q}
            maxLength={200}
            placeholder="Title, URL, note or tag"
          />
        </label>
        <button type="submit" className="btn-primary">
          Search
        </button>
      </form>

      <div className="filters-selects">
        <label>
          Category
          <select
            value={filters.category}
            onChange={(event) => onChange({ ...filters, category: event.target.value })}
          >
            <option value="">All categories</option>
            {categoryMissing && <option value={filters.category}>{filters.category}</option>}
            {categories.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>

        <label>
          Tag
          <select
            value={filters.tag}
            onChange={(event) => onChange({ ...filters, tag: event.target.value })}
          >
            <option value="">All tags</option>
            {tagMissing && <option value={filters.tag}>{filters.tag}</option>}
            {tags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        </label>

        <label>
          Sort by
          <select
            value={filters.sort}
            onChange={(event) => onChange({ ...filters, sort: event.target.value as SortOrder })}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {hasFilters(filters) && (
        <button
          type="button"
          className="btn-secondary"
          // Reset clears the filters but keeps the chosen sort order.
          onClick={() => onChange({ ...filters, q: "", category: "", tag: "" })}
        >
          Reset filters
        </button>
      )}
    </section>
  );
}
