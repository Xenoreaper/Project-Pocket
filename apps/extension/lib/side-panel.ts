/**
 * Open the pocket in the browser's side panel (Chrome) or sidebar (Firefox).
 *
 * The two browsers differ here, so this one helper hides the difference:
 * - Chrome (114+): `chrome.sidePanel.open({ windowId })`, manifest key
 *   `side_panel` and permission `sidePanel`.
 * - Firefox: `browser.sidebarAction.open()`, manifest key `sidebar_action`.
 *   It takes no arguments and has no permission.
 * Both calls must run inside a user gesture (a click), so call this helper
 * directly from a click handler.
 *
 * WXT's `browser` typings do not describe either API, so we declare the small
 * part we use ourselves and detect at run time which one exists. Nothing
 * Chrome-only is called without that check.
 */
import { browser } from "wxt/browser";

/** The two browser-specific APIs, both optional because only one exists. */
interface SidePanelApis {
  /** Chrome only. */
  sidePanel?: { open(options: { windowId: number }): Promise<void> };
  /** Firefox only. */
  sidebarAction?: { open(): Promise<void> };
}

/**
 * Open the side panel / sidebar of the current window.
 *
 * @returns `true` if a panel was opened, `false` if this browser has neither API.
 * @throws whatever the browser throws, e.g. when called outside a user gesture.
 */
export async function openSidePanel(): Promise<boolean> {
  const apis = browser as unknown as SidePanelApis;

  // Firefox first: its `open()` is strict about the user gesture, so nothing
  // is awaited before it. Chrome below awaits `getCurrent()` first; that is a
  // quick local call and the click's activation lasts a few seconds, but it is
  // the main risk of this feature and must be confirmed in the smoke test.
  if (apis.sidebarAction) {
    await apis.sidebarAction.open();
    return true;
  }

  if (apis.sidePanel) {
    // Chrome needs to know which window gets the panel.
    const current = await browser.windows.getCurrent();
    if (current.id === undefined) {
      return false;
    }
    await apis.sidePanel.open({ windowId: current.id });
    return true;
  }

  return false;
}
