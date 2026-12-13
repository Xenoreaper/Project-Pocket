/**
 * Tests of search, filters and sorting in the list (issue #8), through the whole
 * `App`. The fake server records every `GET /api/items` URL, so the tests check
 * which query parameters the app sends and how the screen reacts to the answer.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { PAGE_SIZE } from "./ItemList";
import { installFetch, json, makeItem } from "./test-helpers";

const FACETS = {
  categories: [
    { id: "diy", label: "DIY" },
    { id: "recipes", label: "Recipes" },
  ],
  tags: ["dinner", "Quick"],
};

/** Install a fake server; returns the list of requested `/api/items` URLs. */
function serve(total = 1) {
  const requested: string[] = [];
  installFetch({
    "GET /api/items/facets": () => json(FACETS),
    "GET /api/items": (url) => {
      requested.push(url);
      const params = new URL(url, "http://x").searchParams;
      // Echo the search text as the title, so a test can see which answer is shown.
      const title = `Result for ${params.get("q") ?? "all"} offset ${params.get("offset")}`;
      return json({ items: [makeItem({ title })], total });
    },
    "GET /api/items/item-1/recipe": () => json({ status: null, recipe: null, error: null }),
  });
  return requested;
}

/** Parameters of the n-th (default: last) list request, as a plain object. */
function paramsOf(requested: string[], index = requested.length - 1): Record<string, string> {
  return Object.fromEntries(new URL(requested[index] ?? "", "http://x").searchParams);
}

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
});

describe("filters and search", () => {
  it("starts unfiltered: the request only has limit and offset", async () => {
    const requested = serve();
    render(<App />);

    await screen.findByText("Result for all offset 0");
    expect(paramsOf(requested)).toEqual({ limit: String(PAGE_SIZE), offset: "0" });
  });

  it("offers the server's categories and tags in the selects", async () => {
    serve();
    render(<App />);

    const category = await screen.findByLabelText("Category");
    expect(within(category).getByRole("option", { name: "DIY" })).toBeInTheDocument();
    expect(
      within(screen.getByLabelText("Tag")).getByRole("option", { name: "Quick" }),
    ).toBeVisible();
  });

  it("sends the search text when the form is submitted, trimmed and encoded", async () => {
    const requested = serve();
    render(<App />);
    await screen.findByText("Result for all offset 0");

    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "  mac & cheese  " } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText("Result for mac & cheese offset 0")).toBeInTheDocument();
    expect(paramsOf(requested).q).toBe("mac & cheese");
    // The & is percent-encoded in the URL, so it cannot split the parameters.
    expect(requested.at(-1)).toContain("q=mac+%26+cheese");
  });

  it("combines search, category, tag and sort in one request", async () => {
    const requested = serve();
    render(<App />);
    await screen.findByText("Result for all offset 0");

    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "soup" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("Result for soup offset 0");
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "recipes" } });
    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "Quick" } });
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "title" } });

    await vi.waitFor(() =>
      expect(paramsOf(requested)).toEqual({
        limit: String(PAGE_SIZE),
        offset: "0",
        q: "soup",
        category: "recipes",
        tag: "Quick",
        sort: "title",
      }),
    );
  });

  it.each([
    ["Newest first", "newest", undefined],
    ["Oldest first", "oldest", "oldest"],
    ["Title A–Z", "title", "title"],
  ])("sort order %s is sent as sort=%s", async (label, value, expected) => {
    const requested = serve();
    render(<App />);
    await screen.findByText("Result for all offset 0");

    // Start from another order so choosing "newest" is a real change.
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "oldest" } });
    await vi.waitFor(() => expect(paramsOf(requested).sort).toBe("oldest"));
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value } });

    await vi.waitFor(() => expect(paramsOf(requested).sort).toBe(expected));
    expect(screen.getByRole("option", { name: label })).toBeInTheDocument();
  });

  it("starts again at the first page when a filter changes", async () => {
    const requested = serve(45);
    render(<App />);
    await screen.findByText("Result for all offset 0");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(`Result for all offset ${PAGE_SIZE}`);

    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "diy" } });

    expect(await screen.findByText("Result for all offset 0")).toBeInTheDocument();
    expect(paramsOf(requested)).toMatchObject({ category: "diy", offset: "0" });
  });

  it("keeps the filters while paging", async () => {
    const requested = serve(45);
    render(<App />);
    await screen.findByText("Result for all offset 0");
    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "dinner" } });
    await screen.findByText("Result for all offset 0");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await screen.findByText(`Result for all offset ${PAGE_SIZE}`);
    expect(paramsOf(requested)).toMatchObject({ tag: "dinner", offset: String(PAGE_SIZE) });
  });

  it("Reset clears search, category and tag but keeps the sort order", async () => {
    const requested = serve();
    render(<App />);
    await screen.findByText("Result for all offset 0");
    expect(screen.queryByRole("button", { name: "Reset filters" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "soup" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "diy" } });
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "title" } });
    await screen.findByText("Result for soup offset 0");
    fireEvent.click(await screen.findByRole("button", { name: "Reset filters" }));

    await screen.findByText("Result for all offset 0");
    expect(paramsOf(requested)).toEqual({ limit: String(PAGE_SIZE), offset: "0", sort: "title" });
    // The text field is empty again and the button is gone.
    expect(screen.getByLabelText("Search")).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Reset filters" })).not.toBeInTheDocument();
  });

  it("says when nothing matches, and offers Reset", async () => {
    const requested: string[] = [];
    installFetch({
      "GET /api/items/facets": () => json(FACETS),
      "GET /api/items": (url) => {
        requested.push(url);
        return json({ items: [], total: 0 });
      },
    });
    render(<App />);
    // Without filters an empty list is the "nothing synced" message.
    expect(await screen.findByText(/no synced pages yet/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "diy" } });

    expect(await screen.findByText(/No pages match these filters\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset filters" })).toBeInTheDocument();
  });

  it("still lists the pages when the filter values cannot be loaded", async () => {
    installFetch({
      "GET /api/items/facets": () => json({ detail: "boom" }, 500),
      "GET /api/items": () => json({ items: [makeItem()], total: 1 }),
    });
    render(<App />);

    expect(await screen.findByText("Pasta")).toBeInTheDocument();
    expect(screen.getByLabelText("Category")).toBeInTheDocument();
  });

  it("keeps the filters when coming back from the detail view", async () => {
    const requested = serve();
    render(<App />);
    await screen.findByText("Result for all offset 0");
    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "Quick" } });
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "oldest" } });
    await vi.waitFor(() => expect(paramsOf(requested)).toMatchObject({ tag: "Quick" }));
    await screen.findByRole("button", { name: /Details/ });

    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    fireEvent.click(await screen.findByRole("button", { name: /back/i }));

    expect(await screen.findByLabelText("Tag")).toHaveValue("Quick");
    expect(screen.getByLabelText("Sort by")).toHaveValue("oldest");
    expect(paramsOf(requested)).toMatchObject({ tag: "Quick", sort: "oldest" });
  });
});
