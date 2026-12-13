/**
 * The side panel entry must render the shared popup UI in the wide layout.
 */
import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("side panel entry", () => {
  it("renders the shared App without the open-in-side-panel button", async () => {
    // main.tsx mounts into #root at import time, so provide it first.
    document.body.innerHTML = '<div id="root"></div>';
    const { SidePanelApp } = await import("./main");
    const { container } = render(<SidePanelApp />);

    // The import also mounted its own copy into #root; query only our render.
    const view = within(container);
    expect(await view.findByRole("heading", { name: "Project Pocket" })).toBeInTheDocument();
    expect(container.querySelector("main.popup.sidepanel")).not.toBeNull();
    expect(view.queryByRole("button", { name: "Open in side panel" })).toBeNull();
  });
});
