/**
 * Storage health: how much room the pocket uses and which records are broken.
 *
 * Used by the settings page. `scanStorage` only READS; `repairStorage` removes
 * the records a scan flagged. It never touches anything outside the page,
 * category and tombstone key prefixes, so the login (`pocket:v1:connection`)
 * and the settings keys are safe by construction.
 */
import { isCategoryDefinition, isSavedPage } from "@project-pocket/shared";
import { browser } from "wxt/browser";
import { CATEGORY_KEY_PREFIX, DELETED_KEY_PREFIX, PAGE_KEY_PREFIX, isDeletedPage } from "./storage";

/**
 * Nominal quota of `storage.local` in Chrome MV3 (10 MiB, no `unlimitedStorage`
 * permission). Firefox has no fixed number; we show the same figure as a guide.
 */
export const STORAGE_QUOTA_BYTES = 10 * 1024 * 1024;

/** Only keys with one of these prefixes are "pocket records" we look at. */
const RECORD_PREFIXES = [PAGE_KEY_PREFIX, CATEGORY_KEY_PREFIX, DELETED_KEY_PREFIX];

/** Why a record was flagged. */
export type InvalidReason = "wrong-shape" | "id-mismatch" | "orphaned-tombstone";

/** One flagged record: its key, the raw stored value (for the export) and why. */
export interface InvalidRecord {
  key: string;
  reason: InvalidReason;
  value: unknown;
}

/** One of the largest pages, for the "what takes the space" list. */
export interface LargePage {
  key: string;
  title: string;
  bytes: number;
}

/** Result of a scan. */
export interface StorageReport {
  /** Bytes used by the pocket records. */
  usedBytes: number;
  /** True if the browser measured it; false if we estimated from the JSON size. */
  exact: boolean;
  quotaBytes: number;
  /** Number of valid saved pages. */
  pageCount: number;
  /** The biggest valid pages, largest first (at most 5). */
  largestPages: LargePage[];
  invalid: InvalidRecord[];
}

/** UTF-8 size of a value as JSON, the same way the pocket measures a page. */
function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? "").byteLength;
}

/**
 * Bytes used by the given keys. Chrome has `getBytesInUse`; Firefox does not,
 * so there we add up key length + JSON size, which is close to what Chrome
 * reports (it counts exactly that).
 */
async function measure(
  entries: Record<string, unknown>,
  keys: string[],
): Promise<{ bytes: number; exact: boolean }> {
  const local = browser.storage.local as { getBytesInUse?: (keys: string[]) => Promise<number> };
  if (typeof local.getBytesInUse === "function") {
    try {
      return { bytes: await local.getBytesInUse(keys), exact: true };
    } catch {
      // fall through to the estimate
    }
  }
  const bytes = keys.reduce((sum, key) => sum + key.length + jsonBytes(entries[key]), 0);
  return { bytes, exact: false };
}

/** Read the whole pocket and report usage and invalid records. Writes nothing. */
export async function scanStorage(): Promise<StorageReport> {
  const all: Record<string, unknown> = await browser.storage.local.get(null);
  const keys = Object.keys(all).filter((key) => RECORD_PREFIXES.some((p) => key.startsWith(p)));
  const invalid: InvalidRecord[] = [];
  const pages: LargePage[] = [];
  const pageIds = new Set<string>();

  // First pass: pages (needed to recognise orphaned tombstones in the second).
  for (const key of keys.filter((k) => k.startsWith(PAGE_KEY_PREFIX))) {
    const value = all[key];
    if (!isSavedPage(value)) {
      invalid.push({ key, reason: "wrong-shape", value });
    } else if (key !== `${PAGE_KEY_PREFIX}${value.id}`) {
      invalid.push({ key, reason: "id-mismatch", value });
    } else {
      pageIds.add(value.id);
      pages.push({ key, title: value.title, bytes: jsonBytes(value) });
    }
  }
  for (const key of keys.filter((k) => k.startsWith(CATEGORY_KEY_PREFIX))) {
    const value = all[key];
    // Same rule as getCategories: only well-formed custom categories count.
    if (!isCategoryDefinition(value) || !value.id.startsWith("custom:")) {
      invalid.push({ key, reason: "wrong-shape", value });
    }
  }
  for (const key of keys.filter((k) => k.startsWith(DELETED_KEY_PREFIX))) {
    const value = all[key];
    if (!isDeletedPage(value)) {
      invalid.push({ key, reason: "wrong-shape", value });
    } else if (key !== `${DELETED_KEY_PREFIX}${value.id}`) {
      invalid.push({ key, reason: "id-mismatch", value });
    } else if (pageIds.has(value.id)) {
      // The page still exists, so the next sync would delete its server copy.
      invalid.push({ key, reason: "orphaned-tombstone", value });
    }
  }

  const { bytes, exact } = await measure(all, keys);
  return {
    usedBytes: bytes,
    exact,
    quotaBytes: STORAGE_QUOTA_BYTES,
    pageCount: pages.length,
    largestPages: pages.sort((a, b) => b.bytes - a.bytes).slice(0, 5),
    invalid,
  };
}

/** The flagged records as pretty JSON text, for the "download first" button. */
export function invalidRecordsJson(invalid: InvalidRecord[]): string {
  return JSON.stringify(invalid, null, 2);
}

/**
 * Remove the given flagged records. Keys outside the pocket record prefixes are
 * ignored, so a wrong call can never delete the login or the settings.
 *
 * @returns how many records were removed
 */
export async function repairStorage(invalid: InvalidRecord[]): Promise<number> {
  const keys = invalid
    .map((record) => record.key)
    .filter((key) => RECORD_PREFIXES.some((p) => key.startsWith(p)));
  if (keys.length > 0) await browser.storage.local.remove(keys);
  return keys.length;
}
