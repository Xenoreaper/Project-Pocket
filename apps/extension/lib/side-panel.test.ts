/**
 * Tests for the side panel helper, with fakes for both browser variants.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { getCurrentWindowId, openSidePanel } from "./side-panel";

/** The fake browser object, typed loosely so we can add the missing APIs. */
const fake = fakeBrowser as unknown as Record<string, unknown>;

afterEach(() => {
  delete fake.sidePanel;
  delete fake.sidebarAction;
});

describe("openSidePanel", () => {
  it("opens the Firefox sidebar without arguments", async () => {
    const open = vi.fn().mockResolvedValue(undefined);
    fake.sidebarAction = { open };

    expect(await openSidePanel(undefined)).toBe(true);
    expect(open).toHaveBeenCalledWith();
  });

  it("calls the Chrome side panel synchronously, with the given window id", () => {
    const open = vi.fn().mockResolvedValue(undefined);
    fake.sidePanel = { open };

    // Not awaited: `open` must already have been called, i.e. no await came first.
    void openSidePanel(7);
    expect(open).toHaveBeenCalledWith({ windowId: 7 });
  });

  it("returns false in Chrome while the window id is unknown", async () => {
    const open = vi.fn();
    fake.sidePanel = { open };

    expect(await openSidePanel(undefined)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("passes on the error when the browser refuses (e.g. no user gesture)", async () => {
    fake.sidebarAction = { open: vi.fn().mockRejectedValue(new Error("needs a user gesture")) };

    await expect(openSidePanel(undefined)).rejects.toThrow("needs a user gesture");
  });

  it("returns false in a browser with neither API", async () => {
    delete fake.sidePanel;
    expect(await openSidePanel(1)).toBe(false);
  });
});

describe("getCurrentWindowId", () => {
  it("returns the id of the current window", async () => {
    vi.spyOn(fakeBrowser.windows, "getCurrent").mockResolvedValue({ id: 7 } as never);

    expect(await getCurrentWindowId()).toBe(7);
  });
});
