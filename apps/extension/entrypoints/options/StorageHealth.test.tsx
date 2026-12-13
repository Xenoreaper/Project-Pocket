/**
 * Tests for the "Storage" section of the settings page (fake browser storage).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import StorageHealth from "./StorageHealth";

beforeEach(() => {
  fakeBrowser.reset();
  vi.restoreAllMocks();
});

describe("StorageHealth", () => {
  it("shows usage and needs a confirmation before repairing", async () => {
    await fakeBrowser.storage.local.set({ "pocket:v1:page:bad": 5 });
    render(<StorageHealth />);

    expect(await screen.findByText(/invalid record\(s\) found/)).toBeInTheDocument();
    expect(screen.getByText(/of 10.0 MB used/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Repair" }));
    // Nothing is removed before the user confirms.
    expect((await fakeBrowser.storage.local.get("pocket:v1:page:bad"))["pocket:v1:page:bad"]).toBe(
      5,
    );

    fireEvent.click(screen.getByRole("button", { name: "Yes, remove" }));
    await waitFor(() => expect(screen.getByText(/Removed 1 invalid/)).toBeInTheDocument());
    expect(await fakeBrowser.storage.local.get("pocket:v1:page:bad")).toEqual({});
  });
});
