/**
 * Small display helpers shared by the item list and the item detail view:
 * safe links, site name, dates and ISO-8601 durations.
 */
import type { Recipe, RecipeStep, SyncedItem } from "@project-pocket/shared/api";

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

/**
 * Turn an ISO-8601 duration into whole minutes for the edit form's number field.
 *
 * Days count 1440 minutes, seconds round up. The same pattern as `formatDuration`.
 *
 * @returns the minutes as text ("90"), or "" for a missing or unreadable duration
 */
export function isoToMinutes(iso: string | null): string {
  if (!iso) return "";
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso.trim());
  if (!match) return "";
  const [, days, hours, minutes, seconds] = match;
  const total =
    Number(days ?? 0) * 1440 +
    Number(hours ?? 0) * 60 +
    Number(minutes ?? 0) +
    Math.ceil(Number(seconds ?? 0) / 60);
  return total > 0 ? String(total) : "";
}

/**
 * Turn the form's minutes into an ISO-8601 duration ("90" becomes "PT1H30M").
 *
 * @returns the duration, null if the field is empty or zero, or undefined if the text is
 *   not a whole, non-negative number (the form then shows an error)
 */
export function minutesToIso(text: string): string | null | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d{1,7}$/.test(trimmed)) return undefined;
  const total = Number(trimmed);
  if (total === 0) return null;
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `PT${hours ? `${hours}H` : ""}${minutes ? `${minutes}M` : ""}`;
}

/**
 * Show steps as text for the edit form: one step per line. When the section changes,
 * a line "# Section name" comes first (see `textToSteps`).
 */
export function stepsToText(steps: RecipeStep[]): string {
  const lines: string[] = [];
  let section: string | null = null;
  for (const step of steps) {
    if (step.section && step.section !== section) lines.push(`# ${step.section}`);
    section = step.section;
    lines.push(step.text);
  }
  return lines.join("\n");
}

/**
 * The reverse of `stepsToText`: every non-empty line is a step; a line starting with
 * "# " names the section of the following steps.
 */
export function textToSteps(text: string): RecipeStep[] {
  const steps: RecipeStep[] = [];
  let section: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (line === "#" || line.startsWith("# ")) {
      section = line.slice(1).trim() || null;
    } else {
      steps.push({ text: line, section });
    }
  }
  return steps;
}

/** Split text into trimmed, non-empty lines (the ingredient field). */
export function textToLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** Split "a, b, c" into trimmed, non-empty tags (the tag field). */
export function textToTags(text: string): string[] {
  return text
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
}
