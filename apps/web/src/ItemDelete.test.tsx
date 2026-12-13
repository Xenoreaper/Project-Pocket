/**
 * Tests of deleting a saved page from the detail view (#62): the in-page
 * confirmation, cancel, success, 404 (already gone), other errors and an
 * expired login. They run through `App` with a fake `fetch`, so nothing
 * touches the network.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { headerOf, installFetch, json, makeItem } from "./test-helpers";

/** The text the list shows when the user has no synced pages at all. */
const EMPTY_LIST = /No synced pages yet/;

/**
 * Open the detail view of one item and click "Delete".
 *
 * The first list request returns the item, every later one an empty list (as
 * after a real deletion).
 *
 * @param remove answers `DELETE /api/items/item-1`
 * @returns the fetch mock, to inspect the requests
 */
async function openDeleteQuestion(remove: () => Response) {
  let listRequests = 0;
  const fetchMock = installFetch({
    "GET /api/items": () => {
      listRequests += 1;
      return listRequests === 1
        ? json({ items: [makeItem()], total: 1 })
        : json({ items: [], total: 0 });
    },
    "GET /api/items/item-1/recipe": () => json({ status: "none", recipe: null, error: null }),
    "DELETE /api/items/item-1": remove,
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Details: Pasta" }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  return fetchMock;
}

/** Was a DELETE request sent? */
function deleteSent(fetchMock: ReturnType<typeof installFetch>): boolean {
  return fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE");
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  // Log in as an earlier visit would have left it.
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

describe("deleting a page in the detail view", () => {
  /** The question warns about the extension (ADR 0012) and focuses the safe button. */
  it("asks first, warns about the extension and sends nothing yet", async () => {
    const fetchMock = await openDeleteQuestion(() => new Response(null, { status: 204 }));

    const dialog = screen.getByRole("alertdialog", { name: "Delete this page?" });
    expect(dialog).toHaveTextContent("may upload the page again");
    expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();
    expect(deleteSent(fetchMock)).toBe(false);
  });

  /** "Keep it" closes the question and gives focus back to "Delete". */
  it("cancels without deleting", async () => {
    const fetchMock = await openDeleteQuestion(() => new Response(null, { status: 204 }));

    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus());
    expect(deleteSent(fetchMock)).toBe(false);
  });

  /** Confirming sends DELETE with the token; the list then no longer has the item. */
  it("deletes the page and shows the list without it", async () => {
    const fetchMock = await openDeleteQuestion(() => new Response(null, { status: 204 }));

    fireEvent.click(screen.getByRole("button", { name: "Yes, delete this page" }));

    expect(await screen.findByText(EMPTY_LIST)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Details: Pasta" })).not.toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(headerOf(call?.[1], "Authorization")).toBe("Bearer pkt_stored");
  });

  /** 404 = the page is already gone, which is the wanted result. */
  it("treats a 404 as already deleted", async () => {
    await openDeleteQuestion(() => json({ detail: "Not found" }, 404));

    fireEvent.click(screen.getByRole("button", { name: "Yes, delete this page" }));

    expect(await screen.findByText(EMPTY_LIST)).toBeInTheDocument();
  });

  /** Another failure keeps the detail view, shows an alert and allows another try. */
  it("shows an error when the deletion fails", async () => {
    await openDeleteQuestion(() => json({ detail: "boom" }, 500));

    fireEvent.click(screen.getByRole("button", { name: "Yes, delete this page" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Yes, delete this page" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Pasta", level: 2 })).toBeInTheDocument();
  });

  /** A 401 ends the session like everywhere else in the app. */
  it("returns to the login when the deletion is refused", async () => {
    await openDeleteQuestion(() => json({ detail: "Not authenticated" }, 401));

    fireEvent.click(screen.getByRole("button", { name: "Yes, delete this page" }));

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
  });
});
