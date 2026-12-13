/**
 * Tests of the shared export buttons (`ExportActions`) and of `canExportItem`.
 * The component is rendered on its own with a fake `fetch`, so nothing touches
 * the network. The list and the detail view reuse it; their tests live in
 * `App.test.tsx` and `ItemDetail.test.tsx`.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ExportActions from "./ExportActions";
import { canExportItem } from "./exportHelpers";
import {
  fileResponse,
  headerOf,
  installFetch,
  json,
  makeItem,
  stubDownloads,
} from "./test-helpers";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Render the component for one recipe item with a fixed token. */
function renderActions() {
  const onExpired = vi.fn();
  const getToken = vi.fn(async () => "pkt_test");
  render(
    <ExportActions
      item={makeItem({ id: "a", extractionStatus: "ok" })}
      getToken={getToken}
      onExpired={onExpired}
    />,
  );
  return { onExpired };
}

describe("canExportItem", () => {
  /** Only "ok" and "done" carry a recipe the backend can export. */
  it("allows extracted (ok) and edited (done) recipes only", () => {
    expect(canExportItem(makeItem({ extractionStatus: "ok" }))).toBe(true);
    expect(canExportItem(makeItem({ extractionStatus: "done" }))).toBe(true);
    for (const status of ["failed", "pending", "not_applicable", null] as const) {
      expect(canExportItem(makeItem({ extractionStatus: status }))).toBe(false);
    }
  });
});

describe("ExportActions", () => {
  /** The variant classes are what makes the main action stand out. */
  it("gives Send to Mealie the primary and the downloads the secondary variant", () => {
    renderActions();

    expect(screen.getByRole("button", { name: "Send to Mealie" })).toHaveClass("btn-primary");
    expect(screen.getByRole("button", { name: "Mealie JSON" })).toHaveClass("btn-secondary");
    expect(screen.getByRole("button", { name: "CSV" })).toHaveClass("btn-secondary");
  });

  /** The download uses the server's file name and the bearer token. */
  it("downloads the Mealie JSON with the server's file name", async () => {
    const savedNames = stubDownloads();
    const fetchMock = installFetch({
      "GET /api/items/a/export/mealie": () =>
        fileResponse("soup.mealie.json", "application/json", "{}"),
    });
    renderActions();

    fireEvent.click(screen.getByRole("button", { name: "Mealie JSON" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Mealie JSON downloaded.");
    expect(savedNames).toEqual(["soup.mealie.json"]);
    expect(headerOf(fetchMock.mock.calls[0]?.[1], "Authorization")).toBe("Bearer pkt_test");
  });

  /** The CSV download saves the file and says so. */
  it("downloads the CSV", async () => {
    const savedNames = stubDownloads();
    installFetch({
      "GET /api/items/a/export/csv": () => fileResponse("soup.csv", "text/csv", "name\r\n"),
    });
    renderActions();

    fireEvent.click(screen.getByRole("button", { name: "CSV" }));

    expect(await screen.findByRole("status")).toHaveTextContent("CSV downloaded.");
    expect(savedNames).toEqual(["soup.csv"]);
  });

  /** The push shows the slug Mealie created. */
  it("sends the recipe to Mealie and shows the slug", async () => {
    installFetch({ "POST /api/items/a/export/mealie": () => json({ slug: "soup" }) });
    renderActions();

    fireEvent.click(screen.getByRole("button", { name: "Send to Mealie" }));

    expect(await screen.findByRole("status")).toHaveTextContent('Saved to Mealie as "soup".');
  });

  /** A refused push shows the server's reason and re-enables the buttons. */
  it("shows the error when the export fails", async () => {
    installFetch({
      "POST /api/items/a/export/mealie": () => json({ detail: "Mealie is down." }, 503),
    });
    renderActions();

    fireEvent.click(screen.getByRole("button", { name: "Send to Mealie" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Mealie is down.");
    expect(screen.getByRole("button", { name: "Send to Mealie" })).toBeEnabled();
  });

  /** A double click must not send the recipe to Mealie twice. */
  it("disables all buttons while one export runs", async () => {
    let finish: (response: Response) => void = () => {};
    installFetch({
      "POST /api/items/a/export/mealie": () => new Promise<Response>((r) => (finish = r)),
    });
    renderActions();

    fireEvent.click(screen.getByRole("button", { name: "Send to Mealie" }));

    expect(await screen.findByRole("button", { name: "Sending…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "CSV" })).toBeDisabled();
    finish(json({ slug: "soup" }));
    expect(await screen.findByRole("status")).toBeInTheDocument();
  });

  /** Each card owns its state: a running export on one card does not lock another. */
  it("keeps the busy state per component instance", async () => {
    installFetch({
      "POST /api/items/a/export/mealie": () => new Promise<Response>(() => {}),
    });
    renderActions();
    render(
      <ExportActions
        item={makeItem({ id: "b", extractionStatus: "ok" })}
        getToken={async () => "pkt_test"}
        onExpired={vi.fn()}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: "Send to Mealie" })[0] as HTMLElement);

    await screen.findByRole("button", { name: "Sending…" });
    // The second card's buttons stay usable.
    expect(screen.getByRole("button", { name: "Send to Mealie" })).toBeEnabled();
  });

  /** A 401 hands over to the parent (login screen) instead of showing an error line. */
  it("calls onExpired when the login was refused", async () => {
    installFetch({
      "GET /api/items/a/export/csv": () => json({ detail: "Not authenticated" }, 401),
    });
    const { onExpired } = renderActions();

    fireEvent.click(screen.getByRole("button", { name: "CSV" }));

    await vi.waitFor(() => expect(onExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
