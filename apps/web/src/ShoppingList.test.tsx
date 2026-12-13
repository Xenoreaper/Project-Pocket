/**
 * Tests of the shopping list in the web app (issue #14), through the whole `App`:
 * selecting recipes, the "Shopping list (n)" button, the merged list, download, copy
 * and error handling. `fetch` is replaced by a fake (see `test-helpers.ts`), so nothing
 * touches the network.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { headerOf, installFetch, json, makeItem } from "./test-helpers";

const LIST = {
  lines: [
    {
      amount: "650",
      unit: "g",
      name: "Mehl",
      text: "650 g Mehl",
      sources: ["Pasta", "Brot"],
      group: "Mehl",
    },
    { amount: null, unit: null, name: "Salz", text: "Salz", sources: ["Pasta"], group: "Salz" },
  ],
  recipes: ["Pasta", "Brot"],
  skipped: [],
};

/** The items every test shows: two recipes, an edited one and one without a recipe. */
const ITEMS = [
  makeItem({ id: "a", title: "Pasta", extractionStatus: "ok" }),
  makeItem({ id: "b", title: "Brot", extractionStatus: "done" }),
  makeItem({ id: "c", title: "News", extractionStatus: "failed" }),
];

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(
    "pocket.session",
    JSON.stringify({
      kind: "pocket",
      token: "pkt_stored",
      expiresAt: "2999-01-01T00:00:00Z",
      displayName: "Ada",
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Install a fake server; `shopping` answers POST /api/shopping-list (with any query). */
function serve(shopping: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  return installFetch({
    "GET /api/items": () => json({ items: ITEMS, total: ITEMS.length }),
    "POST /api/shopping-list": shopping,
  });
}

/** The checkbox of one card, found by its accessible name. */
function checkbox(title: string): HTMLElement {
  return screen.getByRole("checkbox", { name: `Add to shopping list: ${title}` });
}

describe("selecting recipes", () => {
  it("offers a checkbox only on cards with a recipe, and no button before a selection", async () => {
    serve(() => json(LIST));
    render(<App />);

    await screen.findByText("Pasta");

    expect(checkbox("Pasta")).toBeVisible();
    expect(checkbox("Brot")).toBeVisible(); // "done" (edited) counts as a recipe
    expect(screen.getAllByRole("checkbox")).toHaveLength(2); // none for the failed item
    expect(screen.queryByRole("button", { name: /Shopping list/ })).toBeNull();
  });

  it("counts the selected recipes in the button and clears the selection", async () => {
    serve(() => json(LIST));
    render(<App />);
    await screen.findByText("Pasta");

    fireEvent.click(checkbox("Pasta"));
    expect(screen.getByRole("button", { name: "Shopping list (1)" })).toBeEnabled();
    fireEvent.click(checkbox("Brot"));
    expect(screen.getByRole("button", { name: "Shopping list (2)" })).toBeEnabled();
    // Unticking removes it again.
    fireEvent.click(checkbox("Brot"));
    expect(screen.getByRole("button", { name: "Shopping list (1)" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));

    expect(screen.queryByRole("button", { name: /Shopping list \(/ })).toBeNull();
    expect(checkbox("Pasta")).not.toBeChecked();
  });
});

describe("closing the panel", () => {
  it("can be closed after every recipe was unticked", async () => {
    serve(() => json(LIST));
    render(<App />);
    await screen.findByText("Pasta");
    fireEvent.click(checkbox("Pasta"));
    fireEvent.click(screen.getByRole("button", { name: "Shopping list (1)" }));
    await screen.findByText("650 g Mehl");

    fireEvent.click(checkbox("Pasta")); // untick: the button is disabled, the panel stays
    expect(screen.getByRole("button", { name: "Shopping list (0)" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));

    expect(screen.queryByText("650 g Mehl")).toBeNull();
    expect(screen.queryByRole("button", { name: /Shopping list \(/ })).toBeNull();
  });
});

describe("the merged list", () => {
  it("sends the selected IDs with the token and shows lines with their sources", async () => {
    const fetchMock = serve(() =>
      json({ ...LIST, skipped: [{ itemId: "x", reason: "no_recipe" }] }),
    );
    render(<App />);
    await screen.findByText("Pasta");
    fireEvent.click(checkbox("Pasta"));
    fireEvent.click(checkbox("Brot"));

    fireEvent.click(screen.getByRole("button", { name: "Shopping list (2)" }));

    const flour = await screen.findByText("650 g Mehl");
    expect(flour.closest("li")).toHaveTextContent("(Pasta, Brot)");
    expect(screen.getByText("Salz")).toBeVisible();
    expect(screen.getByText(/Skipped 1: has no recipe/)).toBeVisible();
    const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/shopping-list");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ itemIds: ["a", "b"] });
    expect(headerOf(call?.[1], "Authorization")).toBe("Bearer pkt_stored");
  });

  it("marks consecutive lines of one ingredient group and leaves single lines alone", async () => {
    /** One line of the fake answer; `group` is what the server sends for the same ingredient. */
    const line = (text: string, name: string, group: string) => ({
      amount: null,
      unit: null,
      name,
      text,
      sources: ["Pasta"],
      group,
    });
    serve(() =>
      json({
        lines: [
          line("1 tsp salt", "salt", "salt"),
          line("1 TL Salz", "Salz", "salt"),
          line("1 Prise Salz", "Salz", "salt"),
          line("1 Frühlingszwiebeln", "Frühlingszwiebeln", "Frühlingszwiebeln"),
        ],
        recipes: ["Pasta"],
        skipped: [],
      }),
    );
    render(<App />);
    await screen.findByText("Pasta");
    fireEvent.click(checkbox("Pasta"));

    fireEvent.click(screen.getByRole("button", { name: "Shopping list (1)" }));

    const first = (await screen.findByText("1 tsp salt")).closest("li");
    expect(first).toHaveClass("shopping-grouped", "shopping-group-start");
    expect(screen.getByText("1 TL Salz").closest("li")).toHaveClass("shopping-grouped");
    expect(screen.getByText("1 TL Salz").closest("li")).not.toHaveClass("shopping-group-start");
    expect(screen.getByText("1 Prise Salz").closest("li")).toHaveClass("shopping-grouped");
    // The line that is alone in its group looks like before.
    expect(screen.getByText("1 Frühlingszwiebeln").closest("li")).not.toHaveClass(
      "shopping-grouped",
    );
  });

  it("says so when none of the selected pages has a recipe", async () => {
    serve(() => json({ lines: [], recipes: [], skipped: [{ itemId: "a", reason: "not_found" }] }));
    render(<App />);
    await screen.findByText("Pasta");
    fireEvent.click(checkbox("Pasta"));

    fireEvent.click(screen.getByRole("button", { name: "Shopping list (1)" }));

    expect(
      await screen.findByText(
        /None of the selected pages has a recipe, so there is nothing to buy/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  });

  it("shows a server error and an unexpected answer as an alert", async () => {
    let calls = 0;
    serve(() => (++calls === 1 ? json({ detail: "Boom." }, 500) : json({ nonsense: true })));
    render(<App />);
    await screen.findByText("Pasta");
    fireEvent.click(checkbox("Pasta"));
    const button = screen.getByRole("button", { name: "Shopping list (1)" });

    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Boom.");

    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("unexpected shopping list"),
    );
  });

  it("returns to the login when the token is refused", async () => {
    serve(() => json({ detail: "no" }, 401));
    render(<App />);
    await screen.findByText("Pasta");
    fireEvent.click(checkbox("Pasta"));

    fireEvent.click(screen.getByRole("button", { name: "Shopping list (1)" }));

    expect(await screen.findByRole("button", { name: /log in/i })).toBeVisible();
  });
});

describe("download and copy", () => {
  /** Show the list for "Pasta" and return the fake fetch. */
  async function openList(markdown: Response | (() => Response)) {
    const fetchMock = serve((url) =>
      url.includes("format=markdown")
        ? typeof markdown === "function"
          ? markdown()
          : markdown
        : json(LIST),
    );
    render(<App />);
    await screen.findByText("Pasta");
    fireEvent.click(checkbox("Pasta"));
    fireEvent.click(screen.getByRole("button", { name: "Shopping list (1)" }));
    await screen.findByText("650 g Mehl");
    return fetchMock;
  }

  /** A Markdown file response as the backend sends it. */
  function mdFile(): Response {
    return new Response("# Shopping list\n\n- [ ] 650 g Mehl\n", {
      status: 200,
      headers: {
        "Content-Type": "text/markdown",
        "Content-Disposition": 'attachment; filename="shopping-list.md"',
      },
    });
  }

  it("downloads the Markdown file under the server's name", async () => {
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:x"),
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    const fetchMock = await openList(mdFile);

    fireEvent.click(screen.getByRole("button", { name: "Download as Markdown" }));

    expect(await screen.findByText("Markdown file downloaded.")).toBeVisible();
    expect(saved).toEqual(["shopping-list.md"]);
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("format=markdown"));
    expect(call?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ itemIds: ["a"] });
  });

  it("copies the Markdown text to the clipboard", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await openList(mdFile);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    expect(await screen.findByText("Copied to the clipboard.")).toBeVisible();
    expect(writeText).toHaveBeenCalledWith("# Shopping list\n\n- [ ] 650 g Mehl\n");
  });

  it("reports a refused clipboard and a failed download", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("Clipboard blocked.");
    });
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await openList(() => mdFile());

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Clipboard blocked.");
  });

  it("reports a failed download", async () => {
    await openList(() => json({ detail: "None of the selected pages has a recipe." }, 409));

    fireEvent.click(screen.getByRole("button", { name: "Download as Markdown" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert.parentElement as HTMLElement).getByText("650 g Mehl")).toBeVisible();
    expect(alert).toHaveTextContent("None of the selected pages has a recipe.");
  });
});
