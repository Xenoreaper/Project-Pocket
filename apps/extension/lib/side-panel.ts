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
 * Open the side panel / sidebar of a window.
 *
 * Nothing is awaited before the browser's `open()` call, so it runs inside the
 * click's user gesture (both browsers require one). That is why the caller
 * passes the window id in: it fetches it earlier with `getCurrentWindowId`.
 *
 * @param windowId id of the window to open the panel in (Chrome only needs it).
 * @returns `true` if a panel was opened, `false` if this browser has no such API
 *   or Chrome has no window id yet.
 * @throws whatever the browser throws, e.g. when called outside a user gesture.
 */
export async function openSidePanel(windowId: number | undefined): Promise<boolean> {
  const apis = browser as unknown as SidePanelApis;

  if (apis.sidebarAction) {
    await apis.sidebarAction.open();
    return true;
  }

  if (apis.sidePanel && windowId !== undefined) {
    await apis.sidePanel.open({ windowId });
    return true;
  }

  return false;
}

/**
 * Id of the current window, to be fetched ahead of the click (e.g. on mount).
 *
 * @returns the id, or `undefined` if the browser does not report one.
 */
export async function getCurrentWindowId(): Promise<number | undefined> {
  const current = await browser.windows.getCurrent();
  return current.id;
}
