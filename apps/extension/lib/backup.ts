/**
 * JSON backup of the local pocket: export and import (issue #23).
 *
 * Why this file exists: the pocket lives only in the browser profile. A backup
 * file protects against a lost profile and makes it easy to move a pocket to
 * another browser. It needs no server and no account.
 *
 * Three steps, kept apart so each is easy to test:
 * 1. `buildBackup`  reads storage and builds the file content (export).
 * 2. `parseBackup` + `planImport` check an uploaded file and compute a preview
 *    WITHOUT writing anything.
 * 3. `applyImport` writes the planned changes (only after the user confirmed).
 *
 * The file format and the merge rules are described in
 * docs/decisions/0014-pocket-json-backup.md. This module does not change
 * `storage.ts`; it only uses its exported helpers and key prefixes.
 */
import {
  isCategoryDefinition,
  isSavedPage,
  type CategoryDefinition,
  type CategoryId,
  type SavedPage,
} from "@project-pocket/shared";
import { browser } from "wxt/browser";
import { getAutoSync } from "./auto-sync";
import { getQuickSaveCategory } from "./quick-save";
import {
  CATEGORY_KEY_PREFIX,
  MAX_STORED_PAGE_BYTES,
  PAGE_KEY_PREFIX,
  getCategories,
  getPages,
  normalizeUrl,
} from "./storage";

/** Marker that tells our files apart from any other JSON file. */
export const BACKUP_FORMAT = "project-pocket-backup";

/** Version of the file layout. Bump it when the layout changes incompatibly. */
export const BACKUP_VERSION = 1;

/** Settings that are safe to put in a file (no tokens, no server address). */
export interface BackupSettings {
  autoSync: boolean;
  quickSaveCategory: CategoryId;
}

/** The content of a backup file. */
export interface PocketBackup {
  format: typeof BACKUP_FORMAT;
  version: number;
  /** When the file was created (ISO-8601 UTC). */
  exportedAt: string;
  pages: SavedPage[];
  /** Custom categories only; the built-in ones are part of the code. */
  categories: CategoryDefinition[];
  settings: BackupSettings;
}

/** Thrown when a file is not a usable backup; the message is shown to the user. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

// ── Export ──────────────────────────────────────────────────────────────────

/**
 * Build the backup object from the current storage.
 *
 * Only pages, custom categories and two harmless settings are read. The login
 * (`pocket:v1:connection`, holds the tokens) is never touched. Each page's
 * sync state is reset to `local`: a `serverId` belongs to one server account
 * and means nothing in another browser.
 */
export async function buildBackup(now: Date = new Date()): Promise<PocketBackup> {
  const [pages, categories, autoSync, quickSaveCategory] = await Promise.all([
    getPages(),
    getCategories(),
    getAutoSync(),
    getQuickSaveCategory(),
  ]);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    pages: pages.map((page) => ({ ...page, sync: { status: "local" } })),
    categories: categories.filter((category) => category.id.startsWith("custom:")),
    settings: { autoSync, quickSaveCategory },
  };
}

/** The suggested file name, e.g. `pocket-backup-2026-12-13.json`. */
export function backupFileName(now: Date = new Date()): string {
  return `pocket-backup-${now.toISOString().slice(0, 10)}.json`;
}

/**
 * Let the browser download `text` as a file.
 *
 * Technique: wrap the text in a `Blob`, make a temporary `blob:` address for
 * it with `URL.createObjectURL`, and click an invisible `<a download>` link
 * that points there. This works in extension pages in Chrome and Firefox
 * without the `downloads` permission (so no extra manifest permission, and no
 * Chrome-only API). The address is released again afterwards to free memory.
 */
export function downloadTextFile(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  // Firefox only follows links that are part of the document.
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Export: build the backup and download it. @returns the backup that was written. */
export async function exportPocket(now: Date = new Date()): Promise<PocketBackup> {
  const backup = await buildBackup(now);
  downloadTextFile(backupFileName(now), JSON.stringify(backup, null, 2));
  return backup;
}

// ── Import: parse and validate ──────────────────────────────────────────────

/** A file after validation: only records that passed the shared guards. */
export interface ParsedBackup {
  pages: SavedPage[];
  categories: CategoryDefinition[];
  /** Records that failed validation and are therefore ignored. */
  skipped: number;
}

/**
 * Check the text of an uploaded file.
 *
 * The file is untrusted. Wrong JSON, a foreign file, an unknown (newer)
 * version or a missing `pages` list reject the whole file. Single bad records
 * are only counted in `skipped`, so one damaged page does not block a restore.
 *
 * @throws BackupError with a readable reason
 */
export function parseBackup(text: string): ParsedBackup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BackupError("This file is not valid JSON.");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new BackupError("This file is not a Pocket backup.");
  }
  const record = data as Record<string, unknown>;
  if (record.format !== BACKUP_FORMAT) {
    throw new BackupError("This file is not a Pocket backup.");
  }
  if (record.version !== BACKUP_VERSION) {
    throw new BackupError(
      `Unsupported backup version ${String(record.version)} (this extension reads version ${BACKUP_VERSION}).`,
    );
  }
  if (!Array.isArray(record.pages)) {
    throw new BackupError("The backup has no list of pages.");
  }
  const rawCategories: unknown[] = Array.isArray(record.categories) ? record.categories : [];

  let skipped = 0;
  const pages: SavedPage[] = [];
  for (const candidate of record.pages) {
    // `normalizeUrl` throws for an unparsable URL; the oversize check mirrors storage.ts.
    if (isSavedPage(candidate) && isStorable(candidate)) pages.push(candidate);
    else skipped += 1;
  }
  const categories: CategoryDefinition[] = [];
  for (const candidate of rawCategories) {
    if (isCategoryDefinition(candidate) && candidate.id.startsWith("custom:")) {
      categories.push(candidate);
    } else skipped += 1;
  }
  return { pages, categories, skipped };
}

/** Whether a page has a parsable URL and fits the per-page storage budget. */
function isStorable(page: SavedPage): boolean {
  try {
    normalizeUrl(page.url);
  } catch {
    return false;
  }
  return new TextEncoder().encode(JSON.stringify(page)).byteLength <= MAX_STORED_PAGE_BYTES;
}

// ── Import: plan (preview) ──────────────────────────────────────────────────

/** What an import would do; nothing is written yet. */
export interface ImportPlan {
  /** Pages to write (new ones, and newer versions of existing ones). */
  writes: SavedPage[];
  /** Custom categories to create. */
  newCategories: CategoryDefinition[];
  /** Numbers for the preview. */
  summary: {
    /** Valid pages in the file (after removing repeats inside the file). */
    pagesInFile: number;
    /** Pages whose URL is not in the pocket yet. */
    newPages: number;
    /** Pages whose URL is already in the pocket. */
    duplicates: number;
    /** Duplicates where the file is newer, so the pocket page gets replaced. */
    updatedPages: number;
    newCategories: number;
    skipped: number;
  };
}

/** `Date.parse` that treats garbage as "very old". */
function time(iso: string): number {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? 0 : value;
}

/**
 * Compute what importing `parsed` into the current pocket would do.
 *
 * Merge rules (same idea as the server's sync): pages are the same page when
 * their normalised URLs match; the version with the newest `updatedAt` wins;
 * on a tie the local page stays. Nothing is ever deleted. Imported pages start
 * as unsynced so automatic sync uploads them; a replaced page that was synced
 * becomes `pending` and keeps its `serverId` so a later delete still reaches
 * the server copy.
 *
 * @param parsed validated file content
 * @param existingPages pages currently in the pocket
 * @param existingCategories all categories currently available (incl. built-in)
 */
export function planImport(
  parsed: ParsedBackup,
  existingPages: readonly SavedPage[],
  existingCategories: readonly CategoryDefinition[],
): ImportPlan {
  // 1. Categories: reuse a local category with the same id or label.
  const knownIds = new Set(existingCategories.map((c) => c.id));
  const byLabel = new Map(existingCategories.map((c) => [c.label.toLowerCase(), c.id]));
  const remap = new Map<CategoryId, CategoryId>();
  const newCategories: CategoryDefinition[] = [];
  for (const category of parsed.categories) {
    if (knownIds.has(category.id)) continue;
    const sameLabel = byLabel.get(category.label.toLowerCase());
    if (sameLabel !== undefined) {
      remap.set(category.id, sameLabel);
    } else {
      newCategories.push(category);
      knownIds.add(category.id);
      byLabel.set(category.label.toLowerCase(), category.id);
    }
  }

  // 2. Repeats inside the file: keep the newest version per URL.
  const fileByUrl = new Map<string, SavedPage>();
  for (const page of parsed.pages) {
    const key = normalizeUrl(page.url);
    const seen = fileByUrl.get(key);
    if (!seen || time(page.updatedAt) > time(seen.updatedAt)) fileByUrl.set(key, page);
  }

  // 3. Compare with the pocket.
  const localByUrl = new Map<string, SavedPage>();
  for (const page of existingPages) {
    try {
      localByUrl.set(normalizeUrl(page.url), page);
    } catch {
      // A local page with a broken URL can never match; ignore it here.
    }
  }
  const usedIds = new Set(existingPages.map((p) => p.id));
  const writes: SavedPage[] = [];
  let duplicates = 0;
  let updatedPages = 0;
  for (const [url, incoming] of fileByUrl) {
    // A category that is neither known nor imported falls back to "other".
    const wanted = remap.get(incoming.category) ?? incoming.category;
    const category = knownIds.has(wanted) ? wanted : "other";
    const local = localByUrl.get(url);
    if (local) {
      duplicates += 1;
      if (time(incoming.updatedAt) <= time(local.updatedAt)) continue;
      updatedPages += 1;
      // Keep the local identity (id, savedAt) so nothing else breaks.
      const serverId =
        local.sync.status === "synced" || local.sync.status === "pending"
          ? local.sync.serverId
          : undefined;
      writes.push({
        ...incoming,
        id: local.id,
        savedAt: local.savedAt,
        url,
        category,
        sync: serverId !== undefined ? { status: "pending", serverId } : { status: "local" },
      });
    } else {
      // A fresh id if the file's id is already used by another local page.
      const id = usedIds.has(incoming.id) ? crypto.randomUUID() : incoming.id;
      usedIds.add(id);
      writes.push({ ...incoming, id, url, category, sync: { status: "local" } });
    }
  }

  return {
    writes,
    newCategories,
    summary: {
      pagesInFile: fileByUrl.size,
      newPages: fileByUrl.size - duplicates,
      duplicates,
      updatedPages,
      newCategories: newCategories.length,
      skipped: parsed.skipped,
    },
  };
}

/** Convenience: parse the text and plan against the live storage. */
export async function previewImport(text: string): Promise<ImportPlan> {
  const parsed = parseBackup(text);
  return planImport(parsed, await getPages(), await getCategories());
}

// ── Import: apply ───────────────────────────────────────────────────────────

/**
 * Write a plan to storage in ONE `set` call (all or nothing, one storage event
 * for auto sync). Categories are written before pages. Never removes anything.
 *
 * @throws BackupError if the browser rejects the write (e.g. quota)
 */
export async function applyImport(plan: ImportPlan): Promise<void> {
  const items: Record<string, unknown> = {};
  for (const category of plan.newCategories) {
    items[`${CATEGORY_KEY_PREFIX}${category.id}`] = category;
  }
  for (const page of plan.writes) {
    items[`${PAGE_KEY_PREFIX}${page.id}`] = page;
  }
  if (Object.keys(items).length === 0) return;
  try {
    await browser.storage.local.set(items);
  } catch (error) {
    throw new BackupError(
      `Could not write the imported pages to local storage: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
  }
}
