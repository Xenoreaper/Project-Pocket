/**
 * Small display helpers shared by the item list and the item detail view:
 * safe links, site name, dates and ISO-8601 durations.
 */
import type { Recipe, SyncedItem } from "@project-pocket/shared/api";

/**
 * Only http(s) addresses become links or images. A saved page's URL (and a
 * recipe's image URL) comes from outside, and a `javascript:` link would run
 * code when clicked.
 *
 * @returns the normalised address, or null if it is not a usable http(s) URL
 */
export function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/** The site to show: the page's own name, else the host of its URL. */
export function siteOf(item: SyncedItem): string {
  if (item.siteName) return item.siteName;
  try {
    return new URL(item.url).hostname;
  } catch {
    return "";
  }
}

/** Format an ISO timestamp for the reader's locale; the raw text if it is invalid. */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString();
}

/**
 * Turn an ISO-8601 duration such as `PT1H30M` into text such as "1 h 30 min".
 *
 * Handles days, hours, minutes and seconds (schema.org recipes use no
 * years/months). The regex has one optional group per unit: `P` starts the
 * duration, `T` separates the date part from the time part.
 *
 * @returns readable text, or the raw input if it is not a duration we understand
 */
export function formatDuration(iso: string): string {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso.trim());
  if (!match) return iso;
  const [, days, hours, minutes, seconds] = match;
  const parts: string[] = [];
  if (days) parts.push(`${Number(days)} d`);
  if (hours) parts.push(`${Number(hours)} h`);
  if (minutes) parts.push(`${Number(minutes)} min`);
  if (seconds) parts.push(`${Number(seconds)} s`);
  // "PT" or "P" alone carries no information: show it unchanged.
  return parts.length > 0 ? parts.join(" ") : iso;
}

/**
 * Heuristic: does this ingredient line state an amount?
 *
 * A line counts as having an amount if it contains a digit ("200 g flour") or
 * a unicode fraction ("½ cup"). It is only a heuristic: "a pinch of salt" has
 * an amount in practice but no digit, and is reported as missing. The regex
 * character class covers ASCII digits and the fraction signs (U+00BC-U+00BE
 * and U+2150-U+215E).
 */
export function hasAmount(ingredient: string): boolean {
  return /[0-9¼-¾⅐-⅞]/.test(ingredient);
}

/**
 * List what is missing from a recipe so the detail view can warn the user.
 *
 * @returns readable problems such as "No instructions"; empty if the recipe looks complete
 */
export function recipeProblems(recipe: Pick<Recipe, "ingredients" | "steps">): string[] {
  const problems: string[] = [];
  if (recipe.steps.length === 0) problems.push("No instructions");
  if (recipe.ingredients.length === 0) {
    problems.push("No ingredients");
  } else if (recipe.ingredients.some((line) => !hasAmount(line))) {
    problems.push("Some ingredients have no amount");
  }
  return problems;
}
