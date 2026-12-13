/**
 * Background script ("service worker" in MV3).
 *
 * Responsibilities:
 * 1. Build the right-click menu with one submenu entry per category.
 * 2. On a menu click, capture the active tab and save it locally.
 *    The keyboard shortcut (`lib/quick-save.ts`) takes the same path.
 * 3. Show the result on the toolbar badge.
 * 4. Sync automatically after a save or edit and every 15 minutes (`lib/auto-sync.ts`).
 * 5. Run a sync when the popup asks for one (`lib/sync.ts`). It runs here, not
 *    in the popup, so it continues when the popup closes.
 *
 * The background script is not always running. Chrome/Firefox start it for an
 * event (install, startup, menu click, storage change) and may suspend it
 * afterwards. Therefore every listener must be registered synchronously at the
 * top level; asynchronous work happens inside the callbacks.
 */
import { browser } from "wxt/browser";
import { ensureAutoSyncAlarm, handleAlarm, handleStorageChange } from "../lib/auto-sync";
import { categoryIdFromMenuItem, installCategoryMenu } from "../lib/context-menu";
import { handleCommand } from "../lib/quick-save";
import { savePageFromMenu, showSaveBadge } from "../lib/save-flow";
import { CATEGORY_KEY_PREFIX, getCategories } from "../lib/storage";
import { isSyncRequest, runSync } from "../lib/sync";

/**
 * Rebuild the context menu from the current built-in and custom categories.
 *
 * Errors are logged instead of thrown: if menu creation fails, the rest of the
 * extension (popup, saved data) should still work.
 */
async function refreshCategoryMenu(): Promise<void> {
  try {
    const categories = await getCategories();
    await installCategoryMenu(browser.contextMenus, categories);
  } catch (error) {
    console.error("[Project Pocket] Could not build the context menu.", error);
  }
}

/**
 * Handle a click on one of our category items.
 *
 * `info.menuItemId` is a string for our items. The tab may be missing on some
 * browser-internal surfaces; in that case we show the error badge instead of
 * failing silently.
 */
async function handleMenuClick(menuItemId: string, tabId: number | undefined): Promise<void> {
  const category = categoryIdFromMenuItem(menuItemId);
  if (!category) {
    // Clicks on the parent "Save to Pocket" item do not select a category.
    return;
  }

  if (tabId === undefined) {
    await showSaveBadge("error");
    return;
  }

  await savePageFromMenu(category, tabId);
}

export default defineBackground(() => {
  // Install/update and browser start are the two moments when the menu needs
  // to exist. Calling refresh immediately also covers extension reloads during
  // development, where onInstalled may not fire again.
  browser.runtime.onInstalled.addListener(() => {
    void refreshCategoryMenu();
  });
  browser.runtime.onStartup.addListener(() => {
    void refreshCategoryMenu();
  });

  // Adding a custom category in the popup writes a storage record. Watching
  // the category prefix keeps the context menu in sync without message passing.
  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }
    const categoryChanged = Object.keys(changes).some((key) => key.startsWith(CATEGORY_KEY_PREFIX));
    if (categoryChanged) {
      void refreshCategoryMenu();
    }
  });

  // Automatic sync: a saved or edited page schedules a debounced sync; the alarm
  // retries pending pages. Top-level listeners let an alarm wake a suspended worker.
  browser.storage.onChanged.addListener((changes, areaName) => {
    handleStorageChange(changes, areaName);
  });
  browser.alarms.onAlarm.addListener((alarm) => handleAlarm(alarm));
  void ensureAutoSyncAlarm();

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (typeof info.menuItemId !== "string") {
      return;
    }
    void handleMenuClick(info.menuItemId, tab?.id);
  });

  // Keyboard shortcut ("quick-save" command in the manifest). `tab` is the tab
  // active when the shortcut was pressed; handleCommand ignores other commands.
  browser.commands.onCommand.addListener((command, tab) => {
    void handleCommand(command, tab);
  });

  // Message passing: the popup sends { type: "pocket:sync" }. Returning `true`
  // tells the browser that `sendResponse` will be called later, after the
  // asynchronous sync. This form works in Chrome and Firefox alike; returning
  // a promise from the listener is not supported everywhere.
  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isSyncRequest(message)) {
      return undefined;
    }
    void runSync().then(sendResponse);
    return true;
  });

  // Ensure the menu exists on the very first run (and after a dev reload).
  void refreshCategoryMenu();
});
