/**
 * Small display helpers shared by the item list and the item detail view:
 * safe links, site name, dates and ISO-8601 durations.
 */
import type { SyncedItem } from "@project-pocket/shared/api";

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
