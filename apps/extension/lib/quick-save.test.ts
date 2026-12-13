/**
 * Tests for the quick-save shortcut: command-to-save wiring, the category
 * setting and the shortcut lookup.
 *
 * The browser pieces (tab lookup, capture, badge) are replaced with `vi.fn()`
 * fakes; the capture/save/badge workflow itself is tested in `save-flow.test.ts`.
 * One test runs the real `savePageFromMenu` to show that a forbidden page ends
 * in the same error badge as in the context menu.
 */
import { describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { CapturedPage } from "./capture";
import {
  DEFAULT_QUICK_SAVE_CATEGORY,
  QUICK_SAVE_CATEGORY_KEY,
  QUICK_SAVE_COMMAND,
  getQuickSaveCategory,
  getQuickSaveShortcut,
  handleCommand,
  setQuickSaveCategory,
  type QuickSaveDeps,
} from "./quick-save";
import { savePageFromMenu } from "./save-flow";
import { addCategory, deleteCategory } from "./storage";

/** Fake dependencies; each test overrides what it cares about. */
function makeDeps(overrides: Partial<QuickSaveDeps> = {}): QuickSaveDeps {
  return {
    queryActiveTab: vi.fn().mockResolvedValue({ id: 7 }),
    getCategory: vi.fn().mockResolvedValue("recipes"),
    save: vi.fn().mockResolvedValue(undefined),
    showBadge: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("handleCommand", () => {
  it("saves the active tab into the configured category", async () => {
    /** No tab in the event: the active tab is looked up. */
    const deps = makeDeps();

    await handleCommand(QUICK_SAVE_COMMAND, undefined, deps);

    expect(deps.save).toHaveBeenCalledWith("recipes", 7);
    expect(deps.showBadge).not.toHaveBeenCalled();
  });

  it("uses the tab from the event without a lookup", async () => {
    /** The browser passes the tab to onCommand; that one wins. */
    const deps = makeDeps();

    await handleCommand(QUICK_SAVE_COMMAND, { id: 3 }, deps);

    expect(deps.save).toHaveBeenCalledWith("recipes", 3);
    expect(deps.queryActiveTab).not.toHaveBeenCalled();
  });

  it("ignores other commands", async () => {
    /** An unknown command name must neither save nor show feedback. */
    const deps = makeDeps();

    await handleCommand("something-else", { id: 3 }, deps);

    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.showBadge).not.toHaveBeenCalled();
  });

  it("shows the error badge when there is no active tab", async () => {
    /** Same feedback as a context-menu click without a tab. */
    const deps = makeDeps({ queryActiveTab: vi.fn().mockResolvedValue(undefined) });

    await handleCommand(QUICK_SAVE_COMMAND, undefined, deps);

    expect(deps.showBadge).toHaveBeenCalledWith("error");
    expect(deps.save).not.toHaveBeenCalled();
  });

  it("shows the error badge when the tab has no id", async () => {
    /** Some browser surfaces report a tab without an id. */
    const deps = makeDeps({ queryActiveTab: vi.fn().mockResolvedValue({}) });

    await handleCommand(QUICK_SAVE_COMMAND, undefined, deps);

    expect(deps.showBadge).toHaveBeenCalledWith("error");
    expect(deps.save).not.toHaveBeenCalled();
  });

  it("shows the error badge when the lookup throws", async () => {
    /** A failing browser call must not become an unhandled rejection. */
    const deps = makeDeps({ queryActiveTab: vi.fn().mockRejectedValue(new Error("boom")) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await handleCommand(QUICK_SAVE_COMMAND, undefined, deps);

    expect(deps.showBadge).toHaveBeenCalledWith("error");
  });

  it("ends in the error badge on a forbidden page, like the context menu", async () => {
    /** Capture is refused on about:/chrome:// pages; the shared save flow shows "!". */
    const showBadge = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const deps = makeDeps({
      showBadge,
      save: (category, tabId) =>
        savePageFromMenu(category, tabId, {
          capturePage: vi.fn().mockRejectedValue(new Error("Cannot access chrome:// URL")),
          savePage: vi.fn(),
          showBadge,
        }),
    });

    await handleCommand(QUICK_SAVE_COMMAND, { id: 3 }, deps);

    expect(showBadge).toHaveBeenCalledWith("error");
  });

  it("saves a captured page through the real save flow", async () => {
    /** Wiring check: category and captured data reach savePage, badge says saved. */
    const captured: CapturedPage = {
      url: "https://example.com/a",
      title: "A",
      snapshot: { jsonLd: [], text: "x", capturedAt: "2026-12-13T10:00:00.000Z", truncated: false },
    };
    const savePage = vi.fn().mockResolvedValue({ created: true, page: {} });
    const showBadge = vi.fn().mockResolvedValue(undefined);
    const deps = makeDeps({
      showBadge,
      save: (category, tabId) =>
        savePageFromMenu(category, tabId, {
          capturePage: vi.fn().mockResolvedValue(captured),
          savePage,
          showBadge,
        }),
    });

    await handleCommand(QUICK_SAVE_COMMAND, { id: 3 }, deps);

    expect(savePage).toHaveBeenCalledWith({ ...captured, category: "recipes" });
    expect(showBadge).toHaveBeenCalledWith("saved");
  });
});

describe("quick-save category setting", () => {
  it("defaults to Other", async () => {
    /** Nothing stored yet. */
    expect(await getQuickSaveCategory()).toBe(DEFAULT_QUICK_SAVE_CATEGORY);
    expect(DEFAULT_QUICK_SAVE_CATEGORY).toBe("other");
  });

  it("stores and reads a category", async () => {
    /** Round trip through browser.storage.local. */
    await setQuickSaveCategory("diy");

    expect(await getQuickSaveCategory()).toBe("diy");
  });

  it("keeps an existing custom category", async () => {
    /** A custom category that still exists is used as chosen. */
    const custom = await addCategory("Weekend cooking");
    await setQuickSaveCategory(custom.id);

    expect(await getQuickSaveCategory()).toBe(custom.id);
  });

  it("falls back to Other after the chosen custom category was deleted", async () => {
    /** Deleting the category in the popup must not leave quick save on an orphan ID. */
    const custom = await addCategory("Weekend cooking");
    await setQuickSaveCategory(custom.id);
    await deleteCategory(custom.id);

    expect(await getQuickSaveCategory()).toBe("other");
  });

  it("falls back to the default for an invalid stored value", async () => {
    /** Corrupted storage must not break saving. */
    await fakeBrowser.storage.local.set({ [QUICK_SAVE_CATEGORY_KEY]: "bogus" });

    expect(await getQuickSaveCategory()).toBe("other");
  });
});

describe("getQuickSaveShortcut", () => {
  /** Install a fake `browser.commands` (the fake browser may lack one). */
  function stubGetAll(getAll: () => Promise<unknown>): void {
    Object.defineProperty(fakeBrowser, "commands", { value: { getAll }, configurable: true });
  }

  it("returns the shortcut of the quick-save command", async () => {
    /** Other commands in the list are ignored. */
    stubGetAll(async () => [
      { name: "other", shortcut: "Ctrl+Q" },
      { name: QUICK_SAVE_COMMAND, shortcut: "Alt+Shift+S" },
    ]);

    expect(await getQuickSaveShortcut()).toBe("Alt+Shift+S");
  });

  it("returns undefined when the browser cannot tell", async () => {
    /** getAll failing must not break the options page. */
    stubGetAll(async () => {
      throw new Error("unsupported");
    });

    expect(await getQuickSaveShortcut()).toBeUndefined();
  });
});
