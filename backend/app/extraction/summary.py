"""
A tiny summary of a stored recipe for the item list (issue #50).

The list shows a status badge per item ("Incomplete recipe", "Edited by you", ...).
Sending every full recipe with the list would make it heavy, so the list carries only
this summary: where the recipe came from and what is missing. It is computed from the
stored `extraction_data` JSON without validating the whole `Recipe` (cheap, and a
slightly outdated row still gets a summary).

The amount rule mirrors `hasAmount` in apps/web/src/itemFormat.ts. Keep both in sync;
both are tested with the same example lines.
"""

import re
from typing import Any, Literal

from app.extraction.base import STATUS_DONE, STATUS_OK

RecipeSource = Literal["script", "llm", "manual"]

# Problem codes; the web app turns them into readable text.
NO_STEPS = "no_steps"
NO_INGREDIENTS = "no_ingredients"
MISSING_AMOUNTS = "missing_amounts"

# A digit, or a unicode fraction: U+00BC-U+00BE (¼ ½ ¾) and U+2150-U+215E (⅓ ⅔ ⅛ ...).
_AMOUNT = re.compile("[0-9¼-¾⅐-⅞]")

_SOURCES = ("script", "llm", "manual")


def has_amount(ingredient: str) -> bool:
    """
    Heuristic: does this ingredient line state an amount?

    True if it contains a digit ("200 g flour") or a unicode fraction ("½ cup").
    "A pinch of salt" has no digit and counts as missing; it is only a heuristic.
    """
    return _AMOUNT.search(ingredient) is not None


def recipe_summary(
    status: str | None, data: dict[str, Any] | None
) -> tuple[RecipeSource | None, list[str]]:
    """
    Summarise a stored recipe.

    Args:
        status: the item's extraction status.
        data: the stored recipe JSON (camelCase), or None.

    Returns:
        (source, problems). Both are empty (None, []) unless the status is "ok" or
        "done" and the data is usable. Problem codes: no_steps, no_ingredients,
        missing_amounts.
    """
    if status not in (STATUS_OK, STATUS_DONE) or not isinstance(data, dict):
        return None, []
    source = data.get("source")
    # A "done" recipe was written by the user, even if an old row lacks the field.
    summary_source: RecipeSource | None = (
        source if source in _SOURCES else ("manual" if status == STATUS_DONE else None)
    )
    ingredients = data.get("ingredients")
    steps = data.get("steps")
    ingredient_lines = (
        [line for line in ingredients if isinstance(line, str)]
        if isinstance(ingredients, list)
        else []
    )
    problems: list[str] = []
    if not isinstance(steps, list) or not steps:
        problems.append(NO_STEPS)
    if not ingredient_lines:
        problems.append(NO_INGREDIENTS)
    elif any(not has_amount(line) for line in ingredient_lines):
        problems.append(MISSING_AMOUNTS)
    return summary_source, problems
