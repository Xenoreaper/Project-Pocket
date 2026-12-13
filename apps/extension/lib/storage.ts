/**
 * Local pocket storage.
 *
 * The extension keeps the user's pocket in `browser.storage.local`, which is
 * an asynchronous key/value store available to the popup and the background
 * service worker. We store one JSON record per page under a versioned key:
 *
 *   pocket:v1:page:<uuid>       → SavedPage
 *   pocket:v1:category:<uuid>   → CategoryDefinition (custom categories only)
 *   pocket:v1:deleted:<uuid>    → DeletedPage (a "tombstone": a synced page the
 *                                 user deleted, waiting for the server delete)
 *
 * Why per-record keys instead of one big array?
 * - Saving/editing one page writes one small record, not the whole pocket.
 * - The popup and background script can change different pages without
 *   overwriting each other's changes (a single array would need a
 *   read-modify-write of everything).
 * - The `v1` prefix gives us a cheap way to migrate to a new layout later.
 *
 * `storage.local` has a quota (roughly 10 MB in current Chrome; Firefox uses
 * a browser-managed IndexedDB-like quota). We therefore cap each page and
 * surface quota/size failures as a `StorageError` instead of losing data
 * silently.
 */
import {
  DEFAULT_CATEGORIES,
  createCustomCategoryId,
  isCategoryDefinition,
  isCategoryId,
  isCustomCategoryId,
  isPageSnapshot,
  isSavedPage,
  type CategoryDefinition,
  type CategoryId,
  type PageSnapshot,
  type SavedPage,
  type SyncState,
} from "@project-pocket/shared";
import { browser } from "wxt/browser";
import { stripTrackingParams } from "./url";

/** Prefix for page records. Bump the version when the shape changes. */
export const PAGE_KEY_PREFIX = "pocket:v1:page:";

/** Prefix for custom-category records. Built-ins are never stored. */
export const CATEGORY_KEY_PREFIX = "pocket:v1:category:";

/** Prefix for tombstones (deleted synced pages; see `deletePage`). */
export const DELETED_KEY_PREFIX = "pocket:v1:deleted:";

/** Maximum serialised size of one page. Keeps quota usage predictable. */
export const MAX_STORED_PAGE_BYTES = 200_000;

/** User-facing limits. They are enforced here even if a caller forgets. */
export const MAX_TAGS = 20;
export const MAX_TAG_CHARS = 40;
export const MAX_NOTE_CHARS = 5_000;
const MAX_TITLE_CHARS = 500;
const MAX_CATEGORY_LABEL_CHARS = 40;

/**
 * Input for saving a page from the context menu.
 *
 * The storage layer fills in identity and bookkeeping fields (`id`, `savedAt`,
 * `updatedAt`, `sync`) and empty user fields (`tags`, `note`).
 */
export interface SavePageInput {
  url: string;
  title: string;
  category: CategoryId;
  favicon?: string;
  description?: string;
  siteName?: string;
  canonicalUrl?: string;
  lang?: string;
  snapshot: PageSnapshot;
}

/** Result of a save, including whether the URL was new or already present. */
export interface SavePageResult {
  page: SavedPage;
  created: boolean;
}

/** Fields the popup is allowed to edit in M1. */
export type PageUpdate = Partial<Pick<SavedPage, "category" | "tags" | "note">>;

/**
 * Error thrown for invalid input, an oversized page, or a failed storage
 * write. The background script turns this into an error badge; the popup can
 * show the message to the user.
 */
export class StorageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StorageError";
  }
}

/**
 * Remove the fragment and known tracking parameters from a URL and return a
 * stable absolute string. Used for the stored URL and for the duplicate
 * comparison, so a page saved with `?utm_source=...` and again without it is
 * one record (and the cleaned URL is what we store).
 *
 * Other query parameters stay: `?id=123` or `?v=...` selects different content.
 * The deny list lives in url.ts.
 *
 * @param rawUrl URL captured from the tab
 * @returns absolute URL without `#fragment` and tracking parameters
 * @throws StorageError if the browser cannot parse the URL
 */
export function normalizeUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    url.hash = "";
    return stripTrackingParams(url).toString();
  } catch (error) {
    throw new StorageError(`Invalid page URL: ${rawUrl}`, { cause: error });
  }
}

/**
 * Trim and deduplicate tags case-insensitively while preserving the first
 * spelling the user typed.
 *
 * @param tags raw tags from the popup or a future importer
 * @returns clean tags in input order
 * @throws StorageError if there are too many tags or one is too long
 */
export function normalizeTags(tags: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const rawTag of tags) {
    const tag = rawTag.trim().replace(/\s+/g, " ");
    if (!tag) {
      continue;
    }
    if (tag.length > MAX_TAG_CHARS) {
      throw new StorageError(`Tags must be at most ${MAX_TAG_CHARS} characters long.`);
    }

    // Tag filters should treat "Pasta" and "pasta" as the same tag.
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(tag);
    }
  }

  if (result.length > MAX_TAGS) {
    throw new StorageError(`A page can have at most ${MAX_TAGS} tags.`);
  }

  return result;
}

/**
 * Validate and trim a note before writing it.
 *
 * @param note free-form user note
 * @returns the note without leading/trailing whitespace
 * @throws StorageError if the note is too long
 */
export function normalizeNote(note: string): string {
  const trimmed = note.trim();
  if (trimmed.length > MAX_NOTE_CHARS) {
    throw new StorageError(`Notes must be at most ${MAX_NOTE_CHARS} characters long.`);
  }
  return trimmed;
}

/**
 * Validate a category label for a new custom category.
 *
 * @param label user-entered label
 * @returns collapsed, trimmed label
 * @throws StorageError if the label is empty or too long
 */
export function normalizeCategoryLabel(label: string): string {
  const normalized = label.trim().replace(/\s+/g, " ");
  if (!normalized) {
    throw new StorageError("A category needs a name.");
  }
  if (normalized.length > MAX_CATEGORY_LABEL_CHARS) {
    throw new StorageError(
      `Category names must be at most ${MAX_CATEGORY_LABEL_CHARS} characters long.`,
    );
  }
  return normalized;
}

/** Read every key in `storage.local`; used by the list/category readers. */
async function getAllStorage(): Promise<Record<string, unknown>> {
  // `get(null)` means "all keys". We filter by prefix below instead of using
  // an index, because the pocket is small and this keeps writes simple.
  return browser.storage.local.get(null);
}

/** Return the storage key for a page id. */
function pageKey(id: string): string {
  return `${PAGE_KEY_PREFIX}${id}`;
}

/** Return the storage key for the tombstone of a deleted page. */
function deletedKey(id: string): string {
  return `${DELETED_KEY_PREFIX}${id}`;
}

/** Return the storage key for a custom category id. */
function categoryKey(id: CategoryId): string {
  return `${CATEGORY_KEY_PREFIX}${id}`;
}

/**
 * Load all valid pages, newest first.
 *
 * Invalid records are skipped with a warning. We deliberately do not delete
 * them: they may contain data that can be recovered manually, and silently
 * removing user data would be worse than showing a slightly shorter list.
 */
export async function getPages(): Promise<SavedPage[]> {
  const all = await getAllStorage();

  return Object.entries(all)
    .filter(([key]) => key.startsWith(PAGE_KEY_PREFIX))
    .flatMap(([key, value]) => {
      if (isSavedPage(value)) {
        return [value];
      }
      console.warn(`Skipping invalid saved page at storage key ${key}`);
      return [];
    })
    .sort((left, right) => {
      const bySavedAt = right.savedAt.localeCompare(left.savedAt);
      return bySavedAt !== 0 ? bySavedAt : left.id.localeCompare(right.id);
    });
}

/**
 * Load one page by id.
 *
 * @returns the page, or `undefined` if it was deleted or is invalid
 */
export async function getPage(id: string): Promise<SavedPage | undefined> {
  const key = pageKey(id);
  const stored = await browser.storage.local.get(key);
  const value = stored[key];
  return isSavedPage(value) ? value : undefined;
}

/**
 * Load built-in categories plus the user's custom categories.
 *
 * Custom categories are sorted by label so the context menu and popup stay
 * predictable. Definitions whose IDs are built-ins are ignored to prevent a
 * corrupted custom record from shadowing "Recipes" etc.
 */
export async function getCategories(): Promise<CategoryDefinition[]> {
  const all = await getAllStorage();
  const custom = Object.entries(all)
    .filter(([key]) => key.startsWith(CATEGORY_KEY_PREFIX))
    .flatMap(([key, value]) => {
      if (!isCategoryDefinition(value)) {
        console.warn(`Skipping invalid custom category at storage key ${key}`);
        return [];
      }
      if (!value.id.startsWith("custom:")) {
        console.warn(`Skipping non-custom category at storage key ${key}`);
        return [];
      }
      return [value];
    })
    .sort((left, right) => left.label.localeCompare(right.label));

  return [...DEFAULT_CATEGORIES, ...custom];
}

/** Make sure a page fits our per-record budget before writing it. */
function assertPageSize(page: SavedPage): void {
  const bytes = new TextEncoder().encode(JSON.stringify(page)).byteLength;
  if (bytes > MAX_STORED_PAGE_BYTES) {
    throw new StorageError(
      `This page snapshot is too large to store (${bytes} bytes, limit ${MAX_STORED_PAGE_BYTES}).`,
    );
  }
}

/** Write one page and translate raw browser errors into our error type. */
async function writePage(page: SavedPage): Promise<void> {
  assertPageSize(page);
  try {
    await browser.storage.local.set({ [pageKey(page.id)]: page });
  } catch (error) {
    throw new StorageError("Could not save the page to local storage.", { cause: error });
  }
}

/** Normalise a title, falling back to the URL when the page has no title. */
function normalizeTitle(title: string, url: string): string {
  const trimmed = title.trim();
  return (trimmed || url).slice(0, MAX_TITLE_CHARS);
}

/**
 * Add optional metadata fields without writing `undefined` values.
 *
 * `browser.storage.local` stores JSON, and `undefined` object properties are
 * omitted by JSON serialisation anyway. Building the object explicitly keeps
 * the in-memory value and the stored value identical, which makes tests easier
 * to reason about.
 */
function withOptionalMetadata(page: SavedPage, input: SavePageInput): SavedPage {
  const next: SavedPage = { ...page };
  if (input.favicon !== undefined) next.favicon = input.favicon;
  else delete next.favicon;
  if (input.description !== undefined) next.description = input.description;
  else delete next.description;
  if (input.siteName !== undefined) next.siteName = input.siteName;
  else delete next.siteName;
  if (input.canonicalUrl !== undefined) next.canonicalUrl = input.canonicalUrl;
  else delete next.canonicalUrl;
  if (input.lang !== undefined) next.lang = input.lang;
  else delete next.lang;
  return next;
}

/**
 * A new `updatedAt` that is always later than the previous one.
 *
 * Two changes within the same millisecond would otherwise get the same time.
 * Sync then could not tell the versions apart (see `setSyncState`), and the
 * server's "newer version wins" rule would treat the second as a repeat.
 *
 * @param previous the page's current `updatedAt`
 * @returns now, or one millisecond after `previous` if that is later
 */
export function nextUpdatedAt(previous: string): string {
  const now = Date.now();
  const last = Date.parse(previous);
  return new Date(Number.isNaN(last) || now > last ? now : last + 1).toISOString();
}

/**
 * The sync state of a page after the user changed it.
 *
 * A synced page has a newer version now, so it must be uploaded again. Pages
 * that were never synced (`local`), already waiting (`pending`) or failed
 * (`error`, retried on every sync anyway) keep their state.
 */
export function afterEdit(sync: SyncState): SyncState {
  // `serverId` stays: if the user deletes the page before the next sync, the
  // server copy must still be found (see `deletePage`).
  return sync.status === "synced" ? { status: "pending", serverId: sync.serverId } : sync;
}

/** Whether the next sync should upload this page. */
export function needsSync(page: SavedPage): boolean {
  return page.sync.status !== "synced";
}

/**
 * Store the result of uploading one page, unless the page changed meanwhile.
 *
 * The upload took a moment. If the user edited the page during that time, its
 * `updatedAt` differs from the uploaded version, and marking it `synced` would
 * hide the newer edit from the next sync. In that case nothing is written.
 *
 * @param id page that was uploaded
 * @param sync new state (`synced` or `error`)
 * @param uploadedUpdatedAt `updatedAt` of the version that was uploaded
 * @returns `true` if the state was stored
 */
export async function setSyncState(
  id: string,
  sync: SyncState,
  uploadedUpdatedAt: string,
): Promise<boolean> {
  const current = await getPage(id);
  if (!current || current.updatedAt !== uploadedUpdatedAt) {
    return false;
  }
  await writePage({ ...current, sync });
  return true;
}

/**
 * Mark every page as never synced.
 *
 * Called when the connection ends: a "synced" state belongs to the server it
 * was uploaded to, and the next login may be another server or account.
 * Uploading again is harmless, because the server merges pages by URL.
 * Pending deletions (tombstones) are dropped too: they were meant for that server.
 */
export async function resetSyncStates(): Promise<void> {
  await clearTombstones();
  const changed = (await getPages())
    .filter((page) => page.sync.status !== "local")
    .map((page) => ({ ...page, sync: { status: "local" } as SyncState }));
  if (changed.length === 0) {
    return;
  }
  try {
    // One write for all pages: one storage event instead of one per page.
    await browser.storage.local.set(
      Object.fromEntries(changed.map((page) => [pageKey(page.id), page])),
    );
  } catch (error) {
    throw new StorageError("Could not reset the sync state.", { cause: error });
  }
}

/**
 * Save a page, updating an existing page with the same normalised URL.
 *
 * Repeated saves are deliberately an upsert:
 * - `id`, `savedAt`, tags and note are preserved;
 * - category, title, metadata and snapshot are refreshed;
 * - `updatedAt` changes, so the popup can show a repeated save as an update;
 * - a page that was already synced becomes `pending` again, so the next sync
 *   uploads the new snapshot (see `afterEdit`).
 *
 * @throws StorageError for invalid input, oversized snapshots or write errors
 */
export async function savePage(input: SavePageInput): Promise<SavePageResult> {
  if (!isCategoryId(input.category)) {
    throw new StorageError(`Unknown category: ${String(input.category)}`);
  }
  if (!isPageSnapshot(input.snapshot)) {
    throw new StorageError("The page snapshot is malformed.");
  }

  const url = normalizeUrl(input.url);
  const now = new Date().toISOString();
  const existing = (await getPages()).find((page) => {
    try {
      return normalizeUrl(page.url) === url;
    } catch {
      return false;
    }
  });

  if (existing) {
    const updated = withOptionalMetadata(
      {
        ...existing,
        url,
        title: normalizeTitle(input.title, url),
        category: input.category,
        snapshot: input.snapshot,
        updatedAt: nextUpdatedAt(existing.updatedAt),
        sync: afterEdit(existing.sync),
      },
      input,
    );
    await writePage(updated);
    return { page: updated, created: false };
  }

  const page = withOptionalMetadata(
    {
      id: crypto.randomUUID(),
      url,
      title: normalizeTitle(input.title, url),
      category: input.category,
      tags: [],
      note: "",
      savedAt: now,
      updatedAt: now,
      snapshot: input.snapshot,
      sync: { status: "local" },
    },
    input,
  );
  await writePage(page);
  return { page, created: true };
}

/**
 * Update the user-editable fields of a page.
 *
 * @returns the updated page, or `undefined` if it no longer exists
 * @throws StorageError if a field is invalid or the write fails
 */
export async function updatePage(id: string, patch: PageUpdate): Promise<SavedPage | undefined> {
  const existing = await getPage(id);
  if (!existing) {
    return undefined;
  }

  if (patch.category !== undefined && !isCategoryId(patch.category)) {
    throw new StorageError(`Unknown category: ${String(patch.category)}`);
  }

  const updated: SavedPage = {
    ...existing,
    ...(patch.category !== undefined ? { category: patch.category } : {}),
    ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
    ...(patch.note !== undefined ? { note: normalizeNote(patch.note) } : {}),
    updatedAt: nextUpdatedAt(existing.updatedAt),
    sync: afterEdit(existing.sync),
  };

  await writePage(updated);
  return updated;
}

/**
 * A page the user deleted locally although a copy exists on the server.
 *
 * It is the small remainder that lets the next sync send `DELETE` to the server
 * (issue #19): the page itself is gone, but without this record the extension
 * would forget that the server still has a copy.
 */
export interface DeletedPage {
  /** The local page id (used as the storage key). */
  id: string;
  /** The ID of the item on the server; what `DELETE /api/items/{id}` needs. */
  serverId: string;
  /** The page URL, only for readable logs and tests. */
  url: string;
  /** When the user deleted it (ISO-8601 UTC). */
  deletedAt: string;
}

/** Type guard for a tombstone read back from storage (untrusted). */
export function isDeletedPage(value: unknown): value is DeletedPage {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.serverId === "string" &&
    typeof record.url === "string" &&
    typeof record.deletedAt === "string"
  );
}

/** The server ID of a page's copy, if it has one (synced, or edited since). */
export function serverIdOf(page: SavedPage): string | undefined {
  return page.sync.status === "synced" || page.sync.status === "pending"
    ? page.sync.serverId
    : undefined;
}

/** All tombstones, oldest first. Invalid records are skipped. */
export async function getTombstones(): Promise<DeletedPage[]> {
  const all = await getAllStorage();
  return Object.entries(all)
    .filter(([key]) => key.startsWith(DELETED_KEY_PREFIX))
    .flatMap(([, value]) => (isDeletedPage(value) ? [value] : []))
    .sort((left, right) => left.deletedAt.localeCompare(right.deletedAt));
}

/** Forget one tombstone, after the server confirmed the deletion (or had none). */
export async function removeTombstone(id: string): Promise<void> {
  try {
    await browser.storage.local.remove(deletedKey(id));
  } catch (error) {
    throw new StorageError("Could not update the pending deletions.", { cause: error });
  }
}

/**
 * Forget all tombstones.
 *
 * Called when the connection ends, for the same reason sync states are reset:
 * the next login may be another server or account, and a stored server ID
 * means nothing there.
 */
export async function clearTombstones(): Promise<void> {
  const keys = Object.keys(await getAllStorage()).filter((key) =>
    key.startsWith(DELETED_KEY_PREFIX),
  );
  if (keys.length === 0) {
    return;
  }
  try {
    await browser.storage.local.remove(keys);
  } catch (error) {
    throw new StorageError("Could not clear the pending deletions.", { cause: error });
  }
}

/**
 * Delete a page permanently.
 *
 * A page that has a copy on the server (it was synced) leaves a tombstone, so
 * the next sync deletes the copy too. A page that never reached the server is
 * simply removed. The tombstone is written FIRST: if the browser stops between
 * the two writes, the page is still there and the user can delete it again,
 * which is better than losing track of the server copy.
 *
 * @returns `true` if a page was removed, `false` if the id was already gone
 */
export async function deletePage(id: string): Promise<boolean> {
  const existing = await getPage(id);
  if (!existing) {
    return false;
  }

  try {
    const serverId = serverIdOf(existing);
    if (serverId !== undefined) {
      const tombstone: DeletedPage = {
        id,
        serverId,
        url: existing.url,
        deletedAt: new Date().toISOString(),
      };
      await browser.storage.local.set({ [deletedKey(id)]: tombstone });
    }
    await browser.storage.local.remove(pageKey(id));
  } catch (error) {
    throw new StorageError("Could not delete the page from local storage.", { cause: error });
  }
  return true;
}

/**
 * Create and store a custom category.
 *
 * Labels are unique case-insensitively among built-in and custom categories,
 * so the context menu never has two identical-looking entries.
 *
 * @param label user-entered category name
 * @returns the created definition
 * @throws StorageError for invalid/duplicate labels or write failures
 */
export async function addCategory(label: string): Promise<CategoryDefinition> {
  const normalizedLabel = normalizeCategoryLabel(label);
  const categories = await getCategories();
  const duplicate = categories.find(
    (category) => category.label.toLowerCase() === normalizedLabel.toLowerCase(),
  );
  if (duplicate) {
    throw new StorageError(`A category named "${normalizedLabel}" already exists.`);
  }

  const definition: CategoryDefinition = {
    // The UUID makes the ID stable even if the label is edited later (not in
    // M1). `crypto.randomUUID()` is available in extension pages.
    id: createCustomCategoryId(crypto.randomUUID()),
    label: normalizedLabel,
  };

  try {
    await browser.storage.local.set({ [categoryKey(definition.id)]: definition });
  } catch (error) {
    throw new StorageError("Could not save the category to local storage.", { cause: error });
  }
  return definition;
}

/**
 * Load the stored definition of one custom category.
 *
 * Both management functions must refuse to touch the built-in categories
 * (they are part of the code, not storage) and fail clearly when the record
 * has already disappeared, e.g. because another popup instance deleted it.
 *
 * @param id category the user wants to manage
 * @returns the stored definition
 * @throws StorageError for built-in or unknown categories
 */
async function getStoredCustomCategory(id: CategoryId): Promise<CategoryDefinition> {
  // A built-in never has the `custom:` prefix, so this one check covers both
  // "is a custom ID" and "is not a built-in".
  if (!isCustomCategoryId(id)) {
    throw new StorageError("Built-in categories cannot be renamed or deleted.");
  }

  const key = categoryKey(id);
  const stored = await browser.storage.local.get(key);
  const value = stored[key];
  // The `id` check catches a record stored under the wrong key.
  if (!isCategoryDefinition(value) || value.id !== id) {
    throw new StorageError("This category no longer exists.");
  }
  return value;
}

/**
 * Rename a custom category without touching the pages in it.
 *
 * Pages store only the category *id* (`custom:<uuid>`), so we rewrite the
 * definition record under the same key: every page stays valid and the label
 * changes everywhere at once. Writing the same key also fires a storage
 * event, which rebuilds the context menu — no message passing needed.
 *
 * Label rules are the same as for `addCategory`: trimmed, 1–40 characters,
 * unique case-insensitively among all categories. Renaming to the same name
 * with different capitalisation is allowed, therefore the category's own
 * current label is excluded from the duplicate check.
 *
 * @param id the custom category to rename
 * @param label the new user-entered name
 * @returns the updated definition
 * @throws StorageError for built-in/unknown categories, invalid or duplicate labels
 */
export async function renameCategory(id: CategoryId, label: string): Promise<CategoryDefinition> {
  const existing = await getStoredCustomCategory(id);
  const normalizedLabel = normalizeCategoryLabel(label);

  const categories = await getCategories();
  const duplicate = categories.find(
    // Skip the category itself so "Weekend cooking" → "Weekend Cooking" works.
    (category) =>
      category.id !== id && category.label.toLowerCase() === normalizedLabel.toLowerCase(),
  );
  if (duplicate) {
    throw new StorageError(`A category named "${normalizedLabel}" already exists.`);
  }

  const updated: CategoryDefinition = { ...existing, label: normalizedLabel };
  try {
    await browser.storage.local.set({ [categoryKey(id)]: updated });
  } catch (error) {
    throw new StorageError("Could not save the category to local storage.", { cause: error });
  }
  return updated;
}

/**
 * Delete a custom category and move its pages to another category.
 *
 * The pages are moved *first*, through the normal `updatePage` path, so each
 * moved page gets a fresh `updatedAt` and a synced page becomes `pending`
 * (see `afterEdit`) — the next sync uploads the recategorised version. If a
 * page write fails, we stop before removing the definition, leaving the
 * category and the remaining pages intact.
 *
 * A page saved into the category *while the deletion runs* can keep the old
 * category ID: the list of pages was already read, so the newcomer is not
 * moved. The popup then shows it with the raw ID as its label (PageCard's
 * fallback) and the user can move it by hand — acceptable for this tiny race.
 *
 * @param id the custom category to delete
 * @param moveTo category that receives the pages; defaults to `other`
 * @throws StorageError for built-in/unknown categories or an unknown target
 */
export async function deleteCategory(id: CategoryId, moveTo: CategoryId = "other"): Promise<void> {
  // Fails for built-ins and for categories that are already gone.
  await getStoredCustomCategory(id);

  // The target must be a category the user actually has, otherwise we would
  // trade one missing definition for another.
  const categories = await getCategories();
  if (!categories.some((category) => category.id === moveTo)) {
    throw new StorageError(`Unknown category: ${String(moveTo)}`);
  }
  if (moveTo === id) {
    // Moving to the deleted category would orphan the pages immediately.
    throw new StorageError("Pages cannot stay in the category that is being deleted.");
  }

  for (const page of await getPages()) {
    if (page.category === id) {
      // A page that disappeared between the read and this write is skipped;
      // it cannot stay in the deleted category anyway.
      await updatePage(page.id, { category: moveTo });
    }
  }

  try {
    // Removing the definition key fires the storage event that rebuilds the
    // context menu without the deleted category.
    await browser.storage.local.remove(categoryKey(id));
  } catch (error) {
    throw new StorageError("Could not delete the category from local storage.", { cause: error });
  }
}
