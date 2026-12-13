/**
 * Tests of the amount heuristic and the problem list in `itemFormat.ts`.
 *
 * `hasAmount` mirrors `has_amount` in backend/app/extraction/summary.py. The example
 * table below is identical to AMOUNT_CASES in backend/tests/test_summary.py: change
 * both together.
 */
import { describe, expect, it } from "vitest";
import { hasAmount, recipeProblems } from "./itemFormat";

/** Example ingredient lines and whether they state an amount (same table as the backend test). */
const AMOUNT_CASES: [line: string, expected: boolean][] = [
  ["200 g flour", true],
  ["2 eggs", true],
  ["½ cup sugar", true],
  ["1¼ cups milk", true],
  ["¾ tsp salt", true],
  ["⅓ cup oil", true],
  ["⅞ cup water", true],
  ["a pinch of salt", false],
  ["salt and pepper", false],
  ["", false],
];

describe("hasAmount", () => {
  // `it.each` runs the same test once per row.
  it.each(AMOUNT_CASES)("%j -> %s", (line, expected) => {
    expect(hasAmount(line)).toBe(expected);
  });
});

describe("recipeProblems", () => {
  const complete = { ingredients: ["200 g spaghetti"], steps: [{ text: "Boil.", section: null }] };

  it("is empty for a complete recipe", () => {
    expect(recipeProblems(complete)).toEqual([]);
  });

  it("lists every missing part", () => {
    expect(recipeProblems({ ...complete, steps: [] })).toEqual(["No instructions"]);
    expect(recipeProblems({ ...complete, ingredients: [] })).toEqual(["No ingredients"]);
    expect(recipeProblems({ ...complete, ingredients: ["2 eggs", "salt"] })).toEqual([
      "Some ingredients have no amount",
    ]);
  });
});
