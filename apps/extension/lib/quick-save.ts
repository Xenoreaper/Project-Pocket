/**
 * Quick save: save the current tab with a keyboard shortcut.
 *
 * The manifest (`wxt.config.ts`) declares a command named `quick-save`. When the
 * user presses its shortcut, the background worker receives
 * `browser.commands.onCommand` and calls `handleCommand` below. That function
 * only decides *which tab* and *which category*; the real work (capture, save,
 * badge) is the same `savePageFromMenu` the context menu uses, so both ways
 * produce identical results and identical feedback.
 *
 * This file also stores the "Quick-save category" setting that the options page
 * edits, and reads the current shortcut so the options page can show it.
 */
import { isCategoryId, type CategoryId } from "@project-pocket/shared";
import { browser } from "wxt/browser";
import { savePageFromMenu, showSaveBadge, type SaveOutcome } from "./save-flow";
import { getCategories } from "./storage";

/** Name of the manifest command. Must match `commands` in `wxt.config.ts`. */
export const QUICK_SAVE_COMMAND = "quick-save";

/** Storage key of the "Quick-save category" setting (a category ID string). */
export const QUICK_SAVE_CATEGORY_KEY = "pocket:v1:settings:quickSaveCategory";

/**
 * Category used while the user has not chosen one.
 *
 * Why "Other" and not "the most recently used category"? A recency rule needs
 * an extra write on every save and makes the result depend on history, so the
 * same keypress could land in different categories. A fixed, visible default
 * is predictable; users who mostly save recipes pick "Recipes" once.
 */
export const DEFAULT_QUICK_SAVE_CATEGORY: CategoryId = "other";

/**
 * Read the quick-save category.
 *
 * A stored value that is not a valid category ID (corrupted or from a future
 * version) falls back to the default instead of failing the save.
 */
export async function getQuickSaveCategory(): Promise<CategoryId> {
  const stored = await browser.storage.local.get(QUICK_SAVE_CATEGORY_KEY);
  const value: unknown = stored[QUICK_SAVE_CATEGORY_KEY];
  if (!isCategoryId(value)) {
    return DEFAULT_QUICK_SAVE_CATEGORY;
  }
  // A custom category can be deleted in the popup after it was chosen here.
  // Checking at read time (instead of updating the setting on deletion) keeps
  // `storage.ts` untouched and also covers any other way a category vanishes.
  const exists = (await getCategories()).some((category) => category.id === value);
  return exists ? value : DEFAULT_QUICK_SAVE_CATEGORY;
}

/** Store the quick-save category (called by the options page). */
export async function setQuickSaveCategory(category: CategoryId): Promise<void> {
  await browser.storage.local.set({ [QUICK_SAVE_CATEGORY_KEY]: category });
}

/** Replaceable parts of the command handler, so tests need no real browser. */
export interface QuickSaveDeps {
  /** Look up the active tab of the focused window. */
  queryActiveTab: () => Promise<{ id?: number } | undefined>;
  getCategory: () => Promise<CategoryId>;
  save: (category: CategoryId, tabId: number) => Promise<unknown>;
  showBadge: (outcome: SaveOutcome) => Promise<void>;
}

/** Production dependencies. */
const defaultDeps: QuickSaveDeps = {
  // `lastFocusedWindow` (not `currentWindow`) because a background worker has
  // no window of its own.
  queryActiveTab: async () =>
    (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0],
  getCategory: getQuickSaveCategory,
  save: savePageFromMenu,
  showBadge: showSaveBadge,
};

/**
 * React to a keyboard command.
 *
 * Does nothing for other commands. Without a usable tab it shows the same "!"
 * badge the context menu shows. Pages the browser forbids (`about:`,
 * `chrome://`, the add-on store) fail inside `capturePage`, and
 * `savePageFromMenu` turns that into the same "!" badge, so no extra check is
 * needed here.
 *
 * @param command command name from `onCommand`
 * @param tab the tab the browser reports (may be missing); the active tab is
 *   looked up when it is
 * @param deps optional fakes for tests
 */
export async function handleCommand(
  command: string,
  tab?: { id?: number },
  deps: QuickSaveDeps = defaultDeps,
): Promise<void> {
  if (command !== QUICK_SAVE_COMMAND) {
    return;
  }

  try {
    const target = tab?.id !== undefined ? tab : await deps.queryActiveTab();
    if (target?.id === undefined) {
      await deps.showBadge("error");
      return;
    }
    await deps.save(await deps.getCategory(), target.id);
  } catch (error) {
    console.error("[Project Pocket] Quick save failed.", error);
    await deps.showBadge("error");
  }
}

/**
 * The shortcut currently assigned to quick save, as text like "Alt+Shift+S".
 *
 * @returns the shortcut, `""` if the user removed it or another extension
 *   took it, or `undefined` when the browser cannot tell
 */
export async function getQuickSaveShortcut(): Promise<string | undefined> {
  try {
    const commands = await browser.commands.getAll();
    return commands.find((command) => command.name === QUICK_SAVE_COMMAND)?.shortcut ?? undefined;
  } catch {
    return undefined;
  }
}
