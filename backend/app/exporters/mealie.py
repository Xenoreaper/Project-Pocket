"""
Mealie exporter: the internal recipe as schema.org/Recipe JSON.

Mealie (https://github.com/mealie-recipes/mealie) does not have a plain
"import this file" format with one stable shape. Its importer
(`POST /api/recipes/create/html-or-json`) does accept a complete
`schema.org/Recipe` object as a JSON string and rebuilds the recipe from it.

Our internal `Recipe` model (`app/extraction/recipe.py`) is already modelled
after schema.org/Recipe, so this module only renames a few fields and wraps the
instruction steps in the shape schema.org expects. That keeps the export stable
across Mealie versions and usable by other tools too.

This module is pure: it never touches the network or the database. The manual
push to a Mealie server lives in `mealie_client.py`.
"""

import json
from typing import Any

from app.extraction.recipe import Recipe, RecipeStep

# schema.org wants the absolute context URL on the root object.
SCHEMA_CONTEXT = "https://schema.org"


def _instructions(steps: list[RecipeStep]) -> list[dict[str, Any]]:
    """
    Turn our flat steps into schema.org `HowToStep` / `HowToSection` objects.

    A step without a section becomes a top-level `HowToStep`. Consecutive steps
    with the same section become one `HowToSection`, because that is what
    schema.org means by a section; a repeated section later in the recipe
    starts a second object so the original order is kept.
    """
    instructions: list[dict[str, Any]] = []
    # The section currently being filled, or None when the last step had none.
    section: dict[str, Any] | None = None

    for step in steps:
        node: dict[str, Any] = {"@type": "HowToStep", "text": step.text}
        if step.section is None:
            instructions.append(node)
            section = None
            continue
        if section is None or section["name"] != step.section:
            section = {"@type": "HowToSection", "name": step.section, "itemListElement": []}
            instructions.append(section)
        section["itemListElement"].append(node)

    return instructions


def to_mealie_recipe(
    recipe: Recipe,
    *,
    source_url: str | None = None,
    tags: list[str] | None = None,
) -> dict[str, Any]:
    """
    Build one schema.org/Recipe object from an extracted recipe.

    Args:
        recipe: the validated recipe stored by the extraction plugin.
        source_url: the original page, exported as `url` (Mealie shows it as
            the recipe's source link).
        tags: optional labels, exported as a comma-separated `keywords` value.

    Returns:
        A JSON-ready dict. Empty optional fields are left out instead of being
        sent as null, so the document stays small and every value is useful.
    """
    data: dict[str, Any] = {
        "@context": SCHEMA_CONTEXT,
        "@type": "Recipe",
        "name": recipe.name,
    }

    # Only set fields that carry information. `if value` also drops empty lists
    # and empty strings, which schema.org consumers would otherwise have to
    # filter out again.
    optional: dict[str, Any] = {
        "description": recipe.description,
        "image": recipe.image,
        "recipeIngredient": recipe.ingredients,
        "recipeInstructions": _instructions(recipe.steps),
        "recipeYield": recipe.recipe_yield,
        "prepTime": recipe.prep_time,
        "cookTime": recipe.cook_time,
        "totalTime": recipe.total_time,
        "url": source_url,
        # schema.org accepts Text or a list; Mealie's scraper reads a string.
        "keywords": ", ".join(tags) if tags else None,
    }
    for key, value in optional.items():
        if value:
            data[key] = value

    return data


def mealie_recipe_json(
    recipe: Recipe,
    *,
    source_url: str | None = None,
    tags: list[str] | None = None,
) -> str:
    """
    Render the Mealie-compatible document as text for a download or a push.

    `ensure_ascii=False` keeps umlauts and other non-ASCII characters readable;
    `indent=2` makes the downloaded file easy to inspect by hand.
    """
    return json.dumps(
        to_mealie_recipe(recipe, source_url=source_url, tags=tags),
        ensure_ascii=False,
        indent=2,
    )
