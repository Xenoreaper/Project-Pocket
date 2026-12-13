/**
 * Tests of the list status badge (issue #50): one test per state, the text
 * labels (never colour alone), the truncated reason, and the badge inside the list.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";
import { MAX_REASON_CHARS, showsBadge, truncate } from "./badgeHelpers";
import ExtractionBadge from "./ExtractionBadge";
import { installFetch, json, makeItem } from "./test-helpers";

describe("ExtractionBadge states", () => {
  it("failed: red 'No recipe' with the short reason", () => {
    render(
      <ExtractionBadge
        item={makeItem({ extractionStatus: "failed", extractionError: "No Recipe found." })}
      />,
    );
    expect(screen.getByText("No recipe")).toHaveClass("status-red");
    expect(screen.getByText("No Recipe found.")).toBeInTheDocument();
  });

  it("failed: a long reason is cut, the full text is in the title", () => {
    const reason = "x".repeat(MAX_REASON_CHARS + 50);
    render(
      <ExtractionBadge item={makeItem({ extractionStatus: "failed", extractionError: reason })} />,
    );
    const shown = screen.getByTitle(reason);
    expect(shown.textContent?.length).toBeLessThanOrEqual(MAX_REASON_CHARS);
    expect(shown.textContent?.endsWith("…")).toBe(true);
  });

  it("failed without a reason: only the badge", () => {
    render(<ExtractionBadge item={makeItem({ extractionStatus: "failed" })} />);
    expect(screen.getByText("No recipe")).toBeInTheDocument();
    expect(document.querySelector(".status-detail")).toBeNull();
  });

  it("pending: blue 'Extracting…'", () => {
    render(<ExtractionBadge item={makeItem({ extractionStatus: "pending" })} />);
    expect(screen.getByText("Extracting…")).toHaveClass("status-blue");
  });

  it("null: grey 'Not extracted yet'", () => {
    render(<ExtractionBadge item={makeItem({ extractionStatus: null })} />);
    expect(screen.getByText("Not extracted yet")).toHaveClass("status-grey");
  });

  it("ok with problems: yellow 'Incomplete recipe', what is missing and the source", () => {
    render(
      <ExtractionBadge
        item={makeItem({
          extractionStatus: "ok",
          recipeSource: "llm",
          recipeProblems: ["no_steps", "missing_amounts"],
        })}
      />,
    );
    expect(screen.getByText("Incomplete recipe")).toHaveClass("status-yellow");
    expect(
      screen.getByText("No instructions · Some ingredients have no amount"),
    ).toBeInTheDocument();
    expect(screen.getByText("Extracted by AI")).toBeInTheDocument();
  });

  it("ok with the third problem code: 'No ingredients'", () => {
    render(
      <ExtractionBadge
        item={makeItem({
          extractionStatus: "ok",
          recipeSource: "script",
          recipeProblems: ["no_ingredients"],
        })}
      />,
    );
    expect(screen.getByText("No ingredients")).toBeInTheDocument();
    expect(screen.getByText("From page data")).toBeInTheDocument();
  });

  it("ok without problems: quiet green 'Complete' and the script source", () => {
    render(<ExtractionBadge item={makeItem({ extractionStatus: "ok", recipeSource: "script" })} />);
    expect(screen.getByText("Complete")).toHaveClass("status-green");
    expect(screen.getByText("From page data")).toBeInTheDocument();
    expect(screen.queryByText("Incomplete recipe")).not.toBeInTheDocument();
  });

  it("an unknown problem code is shown as it is", () => {
    render(
      <ExtractionBadge item={makeItem({ extractionStatus: "ok", recipeProblems: ["new_code"] })} />,
    );
    expect(screen.getByText("new_code")).toBeInTheDocument();
  });

  it("works without the summary fields (older server): badge from the status alone", () => {
    const { recipeSource, recipeProblems, extractionError, ...old } = makeItem({
      extractionStatus: "ok",
    });
    void recipeSource;
    void recipeProblems;
    void extractionError;
    render(<ExtractionBadge item={old} />);
    expect(screen.getByText("Complete")).toBeInTheDocument();
    expect(document.querySelector(".status-source")).toBeNull();

    render(<ExtractionBadge item={{ ...old, extractionStatus: "failed" }} />);
    expect(screen.getByText("No recipe")).toBeInTheDocument();
  });

  it("done: green 'Confirmed' and 'Edited by you'", () => {
    render(
      <ExtractionBadge item={makeItem({ extractionStatus: "done", recipeSource: "manual" })} />,
    );
    expect(screen.getByText("Confirmed")).toHaveClass("status-green");
    expect(screen.getByText("Edited by you")).toBeInTheDocument();
  });

  it("not_applicable and unknown statuses: no badge", () => {
    const { container } = render(
      <ExtractionBadge item={makeItem({ extractionStatus: "not_applicable" })} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(showsBadge(makeItem({ extractionStatus: "not_applicable" }))).toBe(false);
    expect(showsBadge(makeItem({ extractionStatus: "weird" }))).toBe(false);
    expect(showsBadge(makeItem({ extractionStatus: null }))).toBe(true);
  });
});

describe("truncate", () => {
  it("keeps short text and cuts long text with an ellipsis", () => {
    expect(truncate("short", 10)).toBe("short");
    expect(truncate("abcdefghij", 5)).toBe("abcd…");
  });
});

describe("badges in the list", () => {
  it("shows one badge per entry", async () => {
    localStorage.setItem(
      "pocket.session",
      JSON.stringify({
        kind: "pocket",
        token: "pkt_stored",
        expiresAt: "2999-01-01T00:00:00Z",
        displayName: "Ada",
      }),
    );
    installFetch({
      "GET /api/items": () =>
        json({
          items: [
            makeItem({ id: "1", title: "A", extractionStatus: "failed", extractionError: "Nope." }),
            makeItem({ id: "2", title: "B", extractionStatus: "pending" }),
            makeItem({
              id: "3",
              title: "C",
              extractionStatus: "ok",
              recipeSource: "script",
              recipeProblems: ["no_steps"],
            }),
            makeItem({ id: "4", title: "D", extractionStatus: "done", recipeSource: "manual" }),
            makeItem({ id: "5", title: "E", extractionStatus: "not_applicable" }),
          ],
          total: 5,
        }),
    });
    render(<App />);

    expect(await screen.findByText("No recipe")).toBeInTheDocument();
    expect(screen.getByText("Nope.")).toBeInTheDocument();
    expect(screen.getByText("Extracting…")).toBeInTheDocument();
    expect(screen.getByText("Incomplete recipe")).toBeInTheDocument();
    expect(screen.getByText("Confirmed")).toBeInTheDocument();
    // Four of the five cards carry a badge.
    expect(document.querySelectorAll(".item.has-badge")).toHaveLength(4);
  });
});
