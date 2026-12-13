/**
 * Tests for the side panel helper, with fakes for both browser variants.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { openSidePanel } from "./side-panel";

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

    expect(await openSidePanel()).toBe(true);
    expect(open).toHaveBeenCalledWith();
  });

  it("opens the Chrome side panel for the current window", async () => {
    const open = vi.fn().mockResolvedValue(undefined);
    fake.sidePanel = { open };
    vi.spyOn(fakeBrowser.windows, "getCurrent").mockResolvedValue({ id: 7 } as never);

    expect(await openSidePanel()).toBe(true);
    expect(open).toHaveBeenCalledWith({ windowId: 7 });
  });

  it("returns false when the window has no id", async () => {
    const open = vi.fn();
    fake.sidePanel = { open };
    vi.spyOn(fakeBrowser.windows, "getCurrent").mockResolvedValue({} as never);

    expect(await openSidePanel()).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("passes on the error when the browser refuses (e.g. no user gesture)", async () => {
    fake.sidebarAction = { open: vi.fn().mockRejectedValue(new Error("needs a user gesture")) };

    await expect(openSidePanel()).rejects.toThrow("needs a user gesture");
  });

  it("returns false in a browser with neither API", async () => {
    expect(await openSidePanel()).toBe(false);
  });
});
