/**
 * Popup integration tests.
 *
 * They render the real popup against WXT's in-memory fake browser. This keeps
 * the tests close to what a user does: pages are seeded through the storage
 * layer, then the UI is queried by accessible role/label.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { CategoryId } from "@project-pocket/shared";
import {
  CATEGORY_KEY_PREFIX,
  addCategory,
  getCategories,
  getPage,
  getPages,
  savePage,
  setSyncState,
  updatePage,
  type SavePageInput,
} from "../../lib/storage";
import { setAutoSync } from "../../lib/auto-sync";
import { CONNECTION_KEY } from "../../lib/connection";
import App from "./App";

/** Seed one complete page through the real storage layer. */
async function seedPage(overrides: Partial<SavePageInput> = {}) {
  const result = await savePage({
    url: "https://example.com/recipe",
    title: "Test soup",
    category: "recipes",
    favicon: "https://example.com/icon.png",
    snapshot: {
      jsonLd: [{ "@type": "Recipe" }],
      text: "Ingredients",
      capturedAt: "2026-10-22T10:00:00.000Z",
      truncated: false,
    },
    ...overrides,
  });
  return result.page;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("popup App", () => {
  it("shows the empty state when the pocket has no pages", async () => {
    render(<App />);

    expect(await screen.findByText("Nothing saved yet.")).toBeInTheDocument();
    expect(screen.getByText(/right-click any page/i)).toBeInTheDocument();
    expect(screen.getByLabelText("0 saved pages")).toBeInTheDocument();
  });

  it("lists saved pages with links and metadata", async () => {
    const page = await seedPage();
    render(<App />);

    const heading = await screen.findByRole("heading", { name: "Test soup" });
    expect(heading).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Test soup" })).toHaveAttribute("href", page.url);
    expect(screen.getByText(/example\.com/)).toBeInTheDocument();
    expect(screen.getByLabelText("1 saved page")).toBeInTheDocument();
  });

  it("filters by category with the chips", async () => {
    await seedPage();
    await seedPage({ url: "https://example.com/project", title: "Shelf", category: "diy" });
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    expect(screen.getByRole("heading", { name: "Shelf" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^DIY Projects/ }));

    expect(screen.queryByRole("heading", { name: "Test soup" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Shelf" })).toBeInTheDocument();
  });

  it("searches title, tags and notes", async () => {
    const page = await seedPage();
    await updatePage(page.id, { tags: ["vegetarian"], note: "Use the green pot" });
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    const search = screen.getByLabelText("Search");

    fireEvent.change(search, { target: { value: "green pot" } });
    expect(screen.getByRole("heading", { name: "Test soup" })).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "not in this page" } });
    expect(screen.getByText("No pages match this filter.")).toBeInTheDocument();
  });

  it("changes a page category immediately", async () => {
    const page = await seedPage();
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    fireEvent.change(screen.getByLabelText("Category for Test soup"), {
      target: { value: "lyrics" satisfies CategoryId },
    });

    await waitFor(async () => {
      expect((await getPage(page.id))?.category).toBe("lyrics");
    });
    expect(screen.getByLabelText("Category for Test soup")).toHaveValue("lyrics");
  });

  it("edits tags and note through the details form", async () => {
    const page = await seedPage();
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText(/Tags \(comma separated\)/), {
      target: { value: "quick, vegetarian, quick" },
    });
    fireEvent.change(screen.getByLabelText("Note"), {
      target: { value: "  Try with bread  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));

    await waitFor(async () => {
      const updated = await getPage(page.id);
      expect(updated?.tags).toEqual(["quick", "vegetarian"]);
      expect(updated?.note).toBe("Try with bread");
    });

    expect(await screen.findByRole("button", { name: "quick" })).toBeInTheDocument();
    expect(screen.getByText("Try with bread")).toBeInTheDocument();
    expect(screen.queryByLabelText("Note")).not.toBeInTheDocument();
  });

  it("deletes a page after confirmation", async () => {
    const page = await seedPage();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Test soup" })).not.toBeInTheDocument();
    });
    expect(await getPage(page.id)).toBeUndefined();
    expect(screen.getByText("Nothing saved yet.")).toBeInTheDocument();
  });

  it("does not delete when the confirmation is cancelled", async () => {
    const page = await seedPage();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await getPage(page.id)).toBeDefined();
    expect(screen.getByRole("heading", { name: "Test soup" })).toBeInTheDocument();
  });

  it("creates a custom category and shows it as a filter", async () => {
    render(<App />);
    await screen.findByText("Nothing saved yet.");

    fireEvent.change(screen.getByLabelText("New category name"), {
      target: { value: "  Weekend   cooking " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(await screen.findByRole("button", { name: /^Weekend cooking/ })).toBeInTheDocument();
    expect((await getCategories()).some((category) => category.label === "Weekend cooking")).toBe(
      true,
    );
  });

  it("shows a storage error banner instead of crashing", async () => {
    vi.spyOn(fakeBrowser.storage.local, "get").mockRejectedValue(new Error("storage unavailable"));
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent("storage unavailable");
  });

  it("shows custom categories in the recategorise select", async () => {
    const custom = await addCategory("Weekend cooking");
    const page = await seedPage({ category: custom.id });
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    const select = screen.getByLabelText("Category for Test soup");
    expect(within(select).getByRole("option", { name: "Weekend cooking" })).toBeInTheDocument();
    expect(select).toHaveValue(custom.id);
    expect(page.category).toBe(custom.id);
  });
});

describe("popup category management", () => {
  /** The management list at the bottom of the popup, scoped for queries. */
  async function findManager() {
    return within(await screen.findByRole("list", { name: "Custom categories" }));
  }

  it("lists custom categories with rename and delete, but not the built-ins", async () => {
    await addCategory("Weekend cooking");
    render(<App />);

    const manager = await findManager();
    expect(manager.getByText("Weekend cooking")).toBeInTheDocument();
    // Exactly one row means exactly one Rename/Delete pair; the built-in
    // categories appear elsewhere (chips) but never get these buttons.
    expect(manager.getAllByRole("button", { name: "Rename" })).toHaveLength(1);
    expect(manager.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
  });

  it("renames a custom category and keeps its ID for existing pages", async () => {
    const category = await addCategory("Weekend cooking");
    const page = await seedPage({ category: category.id });
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Rename" }));

    // The inline field starts from the current label.
    const field = manager.getByLabelText("New name for Weekend cooking");
    expect(field).toHaveValue("Weekend cooking");
    fireEvent.change(field, { target: { value: "Sunday baking" } });
    fireEvent.click(manager.getByRole("button", { name: "Save" }));

    // The edit form closed and chip plus storage show the new label.
    expect(await screen.findByRole("button", { name: /^Sunday baking/ })).toBeInTheDocument();
    expect((await getCategories()).find((entry) => entry.id === category.id)?.label).toBe(
      "Sunday baking",
    );
    // The page was never rewritten: it still uses the old category ID.
    expect((await getPage(page.id))?.category).toBe(category.id);
  });

  it("shows an error inside the form and keeps it open when the new name is taken", async () => {
    await addCategory("Weekend cooking");
    await addCategory("Baking");
    render(<App />);

    const manager = await findManager();
    // Custom categories are sorted by label, so "Baking" is the first row.
    fireEvent.click(manager.getAllByRole("button", { name: "Rename" })[0]!);
    fireEvent.change(manager.getByLabelText("New name for Baking"), {
      target: { value: "weekend cooking" },
    });
    fireEvent.click(manager.getByRole("button", { name: "Save" }));

    // The message appears twice: inline in the form (scoped by its label so
    // the query does not hit the banner as well) and in the shared banner.
    const form = manager.getByRole("form", { name: "Rename Baking" });
    expect(await within(form).findByRole("alert")).toHaveTextContent(/already exists/i);
    expect(await screen.findAllByRole("alert")).toHaveLength(2);
    // Still in edit mode, so the user can correct the name.
    expect(manager.getByLabelText("New name for Baking")).toBeInTheDocument();
  });

  it("moves keyboard focus into the rename form and back to its row on close", async () => {
    await addCategory("Weekend cooking");
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Rename" }));

    // `autoFocus` lands keyboard users in the text field when the form opens.
    expect(manager.getByLabelText("New name for Weekend cooking")).toHaveFocus();

    fireEvent.click(manager.getByRole("button", { name: "Cancel" }));

    // Closing the form returns focus to the row's "Rename" button instead of
    // dropping it on <body>.
    await waitFor(() => {
      expect(manager.getByRole("button", { name: "Rename" })).toHaveFocus();
    });
  });

  it("moves keyboard focus into the delete form and to the list after the delete", async () => {
    await addCategory("Weekend cooking");
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Delete" }));

    // Focus lands on the move-target select when the form opens.
    expect(manager.getByLabelText("Move its pages to")).toHaveFocus();

    fireEvent.click(manager.getByRole("button", { name: "Delete category" }));

    // The row is gone with the category, so focus falls back to the list.
    // The list *is* the `manager` scope, and `within` only finds descendants,
    // so it is looked up at screen level instead.
    const list = screen.getByRole("list", { name: "Custom categories" });
    await waitFor(() => {
      expect(list).toHaveFocus();
    });
  });

  it("closes the open form when its category disappears from storage", async () => {
    const category = await addCategory("Weekend cooking");
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Rename" }));
    expect(manager.getByLabelText("New name for Weekend cooking")).toBeInTheDocument();

    // Simulate the definition vanishing while the form is open (deleted in
    // another popup window). The storage event makes `App` reload, and the
    // manager drops form state that points at the missing category.
    await fakeBrowser.storage.local.remove(`${CATEGORY_KEY_PREFIX}${category.id}`);

    await waitFor(() => {
      expect(manager.queryByLabelText(/New name for/)).not.toBeInTheDocument();
    });
  });

  it("closes the rename form without saving on Cancel", async () => {
    await addCategory("Weekend cooking");
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Rename" }));
    fireEvent.change(manager.getByLabelText("New name for Weekend cooking"), {
      target: { value: "Sunday baking" },
    });
    fireEvent.click(manager.getByRole("button", { name: "Cancel" }));

    expect(manager.queryByLabelText(/New name for/)).not.toBeInTheDocument();
    expect(
      (await getCategories()).find((entry) => entry.label === "Weekend cooking"),
    ).toBeDefined();
  });

  it("deletes a custom category and moves its pages to the chosen category", async () => {
    const category = await addCategory("Weekend cooking");
    const page = await seedPage({ category: category.id });
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Delete" }));

    // The delete form names the affected pages and defaults to Other.
    expect(manager.getByText("1 page uses this category.")).toBeInTheDocument();
    const moveSelect = manager.getByLabelText("Move its pages to");
    expect(moveSelect).toHaveValue("other");

    fireEvent.change(moveSelect, { target: { value: "recipes" satisfies CategoryId } });
    fireEvent.click(manager.getByRole("button", { name: "Delete category" }));

    await waitFor(async () => {
      expect((await getPage(page.id))?.category).toBe("recipes");
    });
    expect((await getCategories()).some((entry) => entry.id === category.id)).toBe(false);
    // The row is gone together with the category.
    expect(manager.queryByText("Weekend cooking")).not.toBeInTheDocument();
  });

  it("moves pages to Other by default when deleting", async () => {
    const category = await addCategory("Weekend cooking");
    const page = await seedPage({ category: category.id });
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Delete" }));
    fireEvent.click(manager.getByRole("button", { name: "Delete category" }));

    await waitFor(async () => {
      expect((await getPage(page.id))?.category).toBe("other");
    });
  });

  it("does not delete when Cancel is clicked", async () => {
    const category = await addCategory("Weekend cooking");
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Delete" }));
    fireEvent.click(manager.getByRole("button", { name: "Cancel" }));

    expect(manager.getByText("Weekend cooking")).toBeInTheDocument();
    expect((await getCategories()).some((entry) => entry.id === category.id)).toBe(true);
  });

  it("renders a page with a missing category definition and lets the user move it", async () => {
    // Simulate a lost definition: store the page first, then remove the
    // category record behind its ID.
    const category = await addCategory("Weekend cooking");
    const page = await seedPage({ category: category.id });
    await fakeBrowser.storage.local.remove(`${CATEGORY_KEY_PREFIX}${category.id}`);
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    // The card still renders; the select shows the raw ID as its label.
    const select = screen.getByLabelText("Category for Test soup");
    expect(select).toHaveValue(category.id);
    expect(within(select).getByRole("option", { name: category.id })).toBeInTheDocument();

    // The page is movable: picking a known category persists the change.
    fireEvent.change(select, { target: { value: "lyrics" satisfies CategoryId } });
    await waitFor(async () => {
      expect((await getPage(page.id))?.category).toBe("lyrics");
    });
    expect(select).toHaveValue("lyrics");
  });

  it("updates the delete hint when several pages use the category", async () => {
    const category = await addCategory("Weekend cooking");
    await seedPage({ category: category.id });
    await seedPage({ url: "https://example.com/second", category: category.id });
    render(<App />);

    const manager = await findManager();
    fireEvent.click(manager.getByRole("button", { name: "Delete" }));

    expect(manager.getByText("2 pages use this category.")).toBeInTheDocument();
  });
});

describe("popup connection status", () => {
  it("shows that the pocket is local only and links to the settings", async () => {
    const open = vi.spyOn(fakeBrowser.runtime, "openOptionsPage").mockResolvedValue(undefined);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Connect to a server" }));

    expect(screen.getByText("Local only.")).toBeInTheDocument();
    expect(open).toHaveBeenCalled();
  });

  it("shows who is connected to which server", async () => {
    await fakeBrowser.storage.local.set({
      "pocket:v1:connection": {
        serverUrl: "https://pocket.example.org",
        provider: "keycloak",
        user: { id: "u1", displayName: "demo" },
        auth: { kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" },
        connectedAt: "2026-11-27T10:00:00Z",
      },
    });
    render(<App />);

    // The status element is replaced once the connection has loaded, so it is
    // looked up again inside `waitFor`.
    await waitFor(() =>
      expect(screen.getByLabelText("Server connection")).toHaveTextContent("Connected as demo"),
    );
    expect(screen.getByLabelText("Server connection")).toHaveTextContent("pocket.example.org");
  });
});

/**
 * The runtime API typed with the promise form of `sendMessage`. The browser
 * types list several variants, and a spy would otherwise pick a callback one.
 */
function runtime() {
  return fakeBrowser.runtime as unknown as {
    sendMessage: (message: unknown) => Promise<unknown>;
  };
}

describe("popup sync", () => {
  /** Store a connection so the popup shows the sync controls. */
  async function connect(): Promise<void> {
    await fakeBrowser.storage.local.set({
      "pocket:v1:connection": {
        serverUrl: "https://pocket.example.org",
        provider: "local",
        user: { id: "u1", displayName: "anna" },
        auth: { kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" },
        connectedAt: "2026-11-27T10:00:00Z",
      },
    });
  }

  it("shows how many pages wait and a sync state per card", async () => {
    await connect();
    await seedPage();
    render(<App />);

    expect(await screen.findByText("1 page to sync")).toBeInTheDocument();
    expect(screen.getByText("Not synced")).toBeInTheDocument();
  });

  it("hides the sync state while no server is connected", async () => {
    await seedPage();
    render(<App />);

    await screen.findByRole("heading", { name: "Test soup" });
    expect(screen.queryByText("Not synced")).not.toBeInTheDocument();
  });

  it("asks the background worker to sync and shows the result", async () => {
    await connect();
    await seedPage();
    const send = vi.spyOn(runtime(), "sendMessage").mockResolvedValue({
      synced: 1,
      failed: 0,
      remaining: 0,
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Sync now" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Done: 1 synced.");
    expect(send).toHaveBeenCalledWith({ type: "pocket:sync" });
  });

  it("shows why a sync stopped", async () => {
    await connect();
    vi.spyOn(runtime(), "sendMessage").mockResolvedValue({
      synced: 0,
      failed: 0,
      remaining: 1,
      error: "The server could not be reached. Try again later.",
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Sync now" }));

    expect(await screen.findByRole("status")).toHaveTextContent(/could not be reached/);
  });

  it("says that deleting a synced page also deletes it on the server", async () => {
    await connect();
    const page = await seedPage();
    await setSyncState(
      page.id,
      { status: "synced", serverId: "s1", syncedAt: "x" },
      page.updatedAt,
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/also be deleted on the server/));
  });

  it("does not mention the server for a page that was never synced", async () => {
    await connect();
    await seedPage();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    expect(confirm).toHaveBeenCalledWith(expect.not.stringMatching(/server/));
  });
});

describe("popup tag filter and sorting", () => {
  /** Titles of the visible cards, top to bottom. */
  function visibleTitles(): string[] {
    const list = screen.getByRole("region", { name: "Saved pages" });
    return within(list)
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent ?? "");
  }

  /**
   * Save a page at a fixed time. Only `Date` is faked, so the async storage
   * code keeps working; the storage layer stamps `savedAt` from `Date`.
   */
  async function seedAt(isoTime: string, title: string, category: CategoryId, tags: string[]) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(isoTime));
    const page = await seedPage({ url: `https://example.com/${title}`, title, category });
    vi.useRealTimers();
    await updatePage(page.id, { tags });
  }

  /** Three pages: oldest "Banana soup", then "apple pie", newest "Cherry tart". */
  async function seedThree() {
    await seedAt("2026-01-01T10:00:00.000Z", "Banana soup", "recipes", ["Quick", "soup"]);
    await seedAt("2026-02-01T10:00:00.000Z", "apple pie", "recipes", ["sweet"]);
    await seedAt("2026-03-01T10:00:00.000Z", "Cherry tart", "diy", ["quick"]);
  }

  it("filters by one tag, ignoring case, and lists each tag once", async () => {
    await seedThree();
    render(<App />);
    await screen.findByRole("heading", { name: "Cherry tart" });

    const tagSelect = screen.getByLabelText("Tag");
    // "Quick" and "quick" are one entry (spelling of the first page in list order).
    expect(
      within(tagSelect)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["All tags", "quick", "soup", "sweet"]);

    fireEvent.change(tagSelect, { target: { value: "quick" } });
    expect(visibleTitles()).toEqual(["Cherry tart", "Banana soup"]);
  });

  it("combines tag, category and search", async () => {
    await seedThree();
    render(<App />);
    await screen.findByRole("heading", { name: "Cherry tart" });

    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "quick" } });
    fireEvent.click(screen.getByRole("button", { name: /^DIY Projects/ }));
    expect(visibleTitles()).toEqual(["Cherry tart"]);

    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "banana" } });
    expect(screen.getByText("No pages match this filter.")).toBeInTheDocument();
  });

  it("clears the tag filter with All tags", async () => {
    await seedThree();
    render(<App />);
    await screen.findByRole("heading", { name: "Cherry tart" });

    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "sweet" } });
    expect(visibleTitles()).toEqual(["apple pie"]);

    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "" } });
    expect(visibleTitles()).toHaveLength(3);
  });

  it("sets the tag filter when a tag on a card is clicked", async () => {
    await seedThree();
    render(<App />);
    await screen.findByRole("heading", { name: "Cherry tart" });

    fireEvent.click(screen.getByRole("button", { name: "soup" }));

    expect(visibleTitles()).toEqual(["Banana soup"]);
    expect(screen.getByLabelText("Tag")).toHaveValue("soup");
  });

  it("sorts newest first by default, then oldest first and by title", async () => {
    await seedThree();
    render(<App />);
    await screen.findByRole("heading", { name: "Cherry tart" });

    expect(visibleTitles()).toEqual(["Cherry tart", "apple pie", "Banana soup"]);

    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "oldest" } });
    expect(visibleTitles()).toEqual(["Banana soup", "apple pie", "Cherry tart"]);

    // Title order ignores case: "apple pie" comes before "Banana soup".
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "title" } });
    expect(visibleTitles()).toEqual(["apple pie", "Banana soup", "Cherry tart"]);
  });

  it("drops the tag filter when no page has that tag any more", async () => {
    await seedThree();
    render(<App />);
    await screen.findByRole("heading", { name: "Cherry tart" });

    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "sweet" } });
    expect(visibleTitles()).toEqual(["apple pie"]);

    // Retag the only page that had "sweet": the filter must not hide everything.
    const apple = (await getPages()).find((page) => page.title === "apple pie");
    await updatePage(apple?.id ?? "", { tags: [] });

    await waitFor(() => expect(visibleTitles()).toHaveLength(3));
    expect(screen.getByLabelText("Tag")).toHaveValue("");
  });
});

describe("open in side panel", () => {
  // Cleanup in afterEach so a failing assertion cannot leak the fake.
  afterEach(() => {
    delete (fakeBrowser as unknown as Record<string, unknown>).sidebarAction;
    delete (fakeBrowser as unknown as Record<string, unknown>).sidePanel;
  });

  /** Make `windows.getCurrent()` report window 7. */
  function knowWindow(): void {
    vi.spyOn(fakeBrowser.windows, "getCurrent").mockResolvedValue({ id: 7 } as never);
  }

  it("opens the Firefox sidebar directly in the click handler", async () => {
    knowWindow();
    const open = vi.fn().mockResolvedValue(undefined);
    (fakeBrowser as unknown as Record<string, unknown>).sidebarAction = { open };
    vi.spyOn(window, "close").mockImplementation(() => undefined);
    render(<App />);

    const button = await screen.findByRole("button", { name: "Open in side panel" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    // No await between click and assertion: the call happened synchronously.
    expect(open).toHaveBeenCalled();
  });

  it("opens the Chrome side panel synchronously with the known window id", async () => {
    knowWindow();
    const open = vi.fn().mockResolvedValue(undefined);
    (fakeBrowser as unknown as Record<string, unknown>).sidePanel = { open };
    vi.spyOn(window, "close").mockImplementation(() => undefined);
    render(<App />);

    const button = await screen.findByRole("button", { name: "Open in side panel" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(open).toHaveBeenCalledWith({ windowId: 7 });
  });

  it("keeps the button disabled until the window id is known", async () => {
    vi.spyOn(fakeBrowser.windows, "getCurrent").mockReturnValue(
      new Promise(() => undefined) as never,
    );
    render(<App />);

    expect(await screen.findByRole("button", { name: "Open in side panel" })).toBeDisabled();
  });

  it("explains when the browser has no side panel", async () => {
    knowWindow();
    // The fake browser ships a stub `sidePanel`; remove it to mimic an old browser.
    delete (fakeBrowser as unknown as Record<string, unknown>).sidePanel;
    render(<App />);

    // Wait until loading is done, or the initial load would clear the error.
    await waitFor(() => expect(screen.queryByText("Loading your pocket…")).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open in side panel" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open in side panel" }));
    expect(await screen.findByText("This browser has no side panel.")).toBeInTheDocument();
  });
});

describe("auto sync hint", () => {
  /** Store a connection so the popup shows the sync row. */
  async function connect(): Promise<void> {
    await fakeBrowser.storage.local.set({
      [CONNECTION_KEY]: {
        serverUrl: "https://pocket.example.org",
        provider: "local",
        user: { id: "u1", displayName: "anna" },
        auth: { kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" },
        connectedAt: "2026-11-27T10:00:00Z",
      },
    });
  }

  it("says that auto sync is on while connected", async () => {
    /** Default on: a small text, "Sync now" stays available. */
    await connect();
    render(<App />);

    expect(await screen.findByText("Auto sync is on.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync now" })).toBeInTheDocument();
  });

  it("hides the hint when the setting is off", async () => {
    /** No claim about automatic behaviour the user switched off. */
    await connect();
    await setAutoSync(false);
    render(<App />);

    await screen.findByRole("button", { name: "Sync now" });
    expect(screen.queryByText("Auto sync is on.")).not.toBeInTheDocument();
  });
});
