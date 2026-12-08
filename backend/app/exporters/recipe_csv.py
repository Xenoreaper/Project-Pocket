"""
Recipe CSV exporter: exactly one row per extracted recipe.

The internal format stays JSON; CSV is an export format only (AGENTS.md §6).
A recipe has lists (ingredients, steps, tags), but a spreadsheet row has none,
so the lists are joined with a visible separator. Keeping one recipe per row
makes the file easy to sort and filter in a spreadsheet or import elsewhere.

The module is pure: no database, no network.
"""

import csv
import io

from app.extraction.recipe import Recipe, RecipeStep

# Columns of the CSV file. The names are stable, snake_case-independent labels
# for humans, not the camelCase API field names.
COLUMNS = [
    "name",
    "description",
    "recipeYield",
    "prepTime",
    "cookTime",
    "totalTime",
    "ingredients",
    "steps",
    "url",
    "tags",
]

# What separates the entries inside a list column. " | " is unlikely to occur
# in an ingredient or instruction and stays readable in a spreadsheet.
SEPARATOR = " | "

# Spreadsheet programs treat a cell starting with one of these as a formula.
# Recipe text comes from arbitrary web pages, so it must not become executable.
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _cell(value: str) -> str:
    """
    Make one value harmless in a spreadsheet.

    A leading apostrophe tells Excel/LibreOffice that the text is literal. It is
    the usual CSV-injection guard: without it, a page could save a recipe whose
    name is a formula such as `=HYPERLINK(...)`.
    """
    return f"'{value}" if value.startswith(FORMULA_PREFIXES) else value


def _step_text(step: RecipeStep) -> str:
    """Keep the section visible: "Sauce: Brown the beef." instead of losing it."""
    return f"{step.section}: {step.text}" if step.section else step.text


def to_csv_row(
    recipe: Recipe,
    *,
    source_url: str | None = None,
    tags: list[str] | None = None,
) -> dict[str, str]:
    """
    Build the one row of a recipe.

    Every value is a string; missing optional values become an empty cell, which
    is what a spreadsheet expects. Each value goes through `_cell`.
    """
    values = {
        "name": recipe.name,
        "description": recipe.description or "",
        "recipeYield": recipe.recipe_yield or "",
        "prepTime": recipe.prep_time or "",
        "cookTime": recipe.cook_time or "",
        "totalTime": recipe.total_time or "",
        "ingredients": SEPARATOR.join(recipe.ingredients),
        "steps": SEPARATOR.join(_step_text(step) for step in recipe.steps),
        "url": source_url or "",
        "tags": SEPARATOR.join(tags or []),
    }
    return {key: _cell(value) for key, value in values.items()}


def render_recipe_csv(
    recipe: Recipe,
    *,
    source_url: str | None = None,
    tags: list[str] | None = None,
) -> str:
    """
    Render a recipe as CSV text: a header row plus one data row.

    `csv.DictWriter` quotes fields that contain the separator, a comma, a quote
    or a line break, so the output stays valid even when a recipe does.
    `lineterminator="\\r\\n"` is the RFC 4180 line ending that spreadsheet
    programs expect.
    """
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=COLUMNS, lineterminator="\r\n")
    writer.writeheader()
    writer.writerow(to_csv_row(recipe, source_url=source_url, tags=tags))
    return buffer.getvalue()
