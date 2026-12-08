"""
Recipe extraction from schema.org JSON-LD.

Most recipe sites embed a machine-readable `schema.org/Recipe` in their page as
JSON-LD. The extension already captured those blocks in `snapshot.jsonLd`, so the
cheapest extraction is to find that object and tidy it up. Real-world data is
messy, so nearly every field can arrive in several shapes; the helpers below
normalise them. The result is validated with `Recipe`, an internal format modelled
after schema.org/Recipe (AGENTS.md section 6).
"""

import html
import re
from typing import Any, Literal

from pydantic import Field, ValidationError

from app.api.schemas import ApiModel
from app.extraction.base import ExtractionError

# ISO 8601 durations as schema.org uses them, e.g. "PT1H30M" or "P1DT2H". Every
# part is optional, so the bare strings "P" and "PT" also match; `_duration`
# rejects those two explicitly.
_DURATION = re.compile(r"^P(?:\d+D)?(?:T(?:\d+H)?(?:\d+M)?(?:\d+S)?)?$")
# HTML tags inside text, e.g. "<b>1 cup</b>" (some sites leave markup in JSON-LD).
_TAG = re.compile(r"<[^>]+>")


class RecipeStep(ApiModel):
    """One instruction step; `section` is the heading of a HowToSection, if any."""

    text: str = Field(min_length=1)
    section: str | None = None


class Recipe(ApiModel):
    """
    A validated recipe, modelled after schema.org/Recipe.

    It subclasses `ApiModel` so the same class is the API response shape
    (camelCase JSON) and the stored shape.
    """

    name: str = Field(min_length=1)
    description: str | None = None
    image: str | None = None
    ingredients: list[str] = Field(default_factory=list)
    steps: list[RecipeStep] = Field(default_factory=list)
    # schema.org allows a number or text here, so we keep it as text ("4 servings").
    recipe_yield: str | None = None
    # ISO 8601 durations as strings; parsing to minutes is left to whoever needs it.
    prep_time: str | None = None
    cook_time: str | None = None
    total_time: str | None = None
    # Where the data came from: "script" (JSON-LD), "llm" (fallback) or "manual" (the
    # user edited it, ADR 0009). Lets the UI and exports tell them apart, because LLM
    # output deserves a second look.
    source: Literal["script", "llm", "manual"] = "script"


def _text(value: Any) -> str | None:
    """Return a cleaned string (no HTML tags, unescaped, trimmed) or None if empty."""
    if isinstance(value, bool) or not isinstance(value, str | int | float):
        return None
    cleaned = html.unescape(_TAG.sub("", str(value)))
    # Collapse runs of whitespace, e.g. newlines inside an ingredient.
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or None


def _types(node: dict[str, Any]) -> list[str]:
    """Return the `@type` of a JSON-LD node as a list of short names (string or list)."""
    raw = node.get("@type")
    values = raw if isinstance(raw, list) else [raw]
    # "https://schema.org/Recipe" and "schema:Recipe" both end in "Recipe".
    return [v.rsplit("/", 1)[-1].rsplit(":", 1)[-1] for v in values if isinstance(v, str)]


def _find_recipe(nodes: list[Any]) -> dict[str, Any] | None:
    """
    Find the first node of type Recipe, looking into lists and `@graph`.

    JSON-LD can be one object, a list of objects, or an object whose `@graph` holds
    several (typically WebPage, Organization and Recipe side by side).
    """
    for node in nodes:
        found: dict[str, Any] | None = None
        if isinstance(node, list):
            found = _find_recipe(node)
        elif isinstance(node, dict):
            if "Recipe" in _types(node):
                return node
            graph = node.get("@graph")
            if isinstance(graph, list):
                found = _find_recipe(graph)
        if found is not None:
            return found
    return None


def _first_text(value: Any) -> str | None:
    """Return the first non-empty text of a string-or-list value."""
    if isinstance(value, list):
        for entry in value:
            text = _first_text(entry)
            if text is not None:
                return text
        return None
    return _text(value)


def _image(value: Any) -> str | None:
    """Return an image URL from a string, an ImageObject (`url`) or a list of those."""
    if isinstance(value, list):
        for entry in value:
            url = _image(entry)
            if url is not None:
                return url
        return None
    if isinstance(value, dict):
        return _text(value.get("url") or value.get("contentUrl"))
    return _text(value)


def _duration(value: Any) -> str | None:
    """Return the value if it is a valid, non-empty ISO 8601 duration, else None."""
    text = _text(value)
    if text is None or text in ("P", "PT") or not _DURATION.match(text):
        return None
    return text


def _steps(value: Any, section: str | None = None) -> list[RecipeStep]:
    """
    Flatten `recipeInstructions` into steps.

    It may be one string (steps separated by line breaks), a list of strings, a
    list of HowToStep objects (`text`), or HowToSection objects whose
    `itemListElement` holds further steps.
    """
    if isinstance(value, str):
        # Plain text: one step per non-empty line (or `<br>` tag).
        lines = (_text(line) for line in re.split(r"[\r\n]+|<br\s*/?>", value))
        return [RecipeStep(text=line, section=section) for line in lines if line]
    if isinstance(value, list):
        return [step for entry in value for step in _steps(entry, section)]
    if isinstance(value, dict):
        if "HowToSection" in _types(value) or "itemListElement" in value:
            return _steps(value.get("itemListElement"), _text(value.get("name")) or section)
        # A HowToStep: `text` is the instruction, `name` is often only a short title.
        text = _text(value.get("text")) or _text(value.get("name"))
        return [RecipeStep(text=text, section=section)] if text else []
    return []


def _ingredients(value: Any) -> list[str]:
    """Return ingredient lines; a lone string counts as one ingredient."""
    entries = value if isinstance(value, list) else [value]
    texts = (_text(entry) for entry in entries)
    return [text for text in texts if text]


def clean_manual_recipe(recipe: Recipe) -> Recipe:
    """
    Check and tidy a recipe the user typed in (`PUT /api/items/{id}/recipe`).

    Pydantic has already checked the types and the non-empty name. This adds what a
    human can get wrong: blank lines, a broken duration, an image that is not a web
    address. Text is trimmed; the result is marked `source="manual"`.

    Raises:
        ValueError: with a readable message for the first problem found.
    """
    name = recipe.name.strip()
    if not name:
        raise ValueError("The recipe needs a name.")
    ingredients = [line.strip() for line in recipe.ingredients]
    if any(not line for line in ingredients):
        raise ValueError("Ingredients must not be empty lines.")
    if any(not step.text.strip() for step in recipe.steps):
        raise ValueError("Steps must not be empty.")
    steps = [
        RecipeStep(text=step.text.strip(), section=(step.section or "").strip() or None)
        for step in recipe.steps
    ]
    image = (recipe.image or "").strip() or None
    if image is not None and not re.match(r"^https?://\S+$", image):
        raise ValueError("The image must be a web address starting with http:// or https://.")
    durations: dict[str, str | None] = {}
    for label, field, value in (
        ("Prep time", "prep_time", recipe.prep_time),
        ("Cook time", "cook_time", recipe.cook_time),
        ("Total time", "total_time", recipe.total_time),
    ):
        text = (value or "").strip() or None
        if text is not None and _duration(text) is None:
            raise ValueError(f"{label} must be an ISO 8601 duration such as PT1H30M.")
        durations[field] = text
    return Recipe(
        name=name,
        description=(recipe.description or "").strip() or None,
        image=image,
        ingredients=ingredients,
        steps=steps,
        recipe_yield=(recipe.recipe_yield or "").strip() or None,
        source="manual",
        **durations,
    )


def recipe_from_node(node: dict[str, Any], source: Literal["script", "llm"] = "script") -> Recipe:
    """
    Build a validated `Recipe` from one schema.org/Recipe-shaped dict.

    Used for real JSON-LD (`source="script"`) and for the answer of the LLM fallback
    (`source="llm"`), so both go through the same cleaning and the same validation.

    Raises:
        ExtractionError: if what the node contains is not a usable recipe (no name,
            or neither ingredients nor steps).
    """
    try:
        recipe = Recipe(
            name=_first_text(node.get("name")) or "",
            description=_first_text(node.get("description")),
            image=_image(node.get("image")),
            ingredients=_ingredients(node.get("recipeIngredient")),
            steps=_steps(node.get("recipeInstructions")),
            recipe_yield=_first_text(node.get("recipeYield")),
            prep_time=_duration(node.get("prepTime")),
            cook_time=_duration(node.get("cookTime")),
            total_time=_duration(node.get("totalTime")),
            source=source,
        )
    except ValidationError as error:
        # Normally only an empty name; report the first problem in plain words.
        first = error.errors()[0]
        location = ".".join(str(part) for part in first["loc"])
        message = f"The recipe data is invalid: {location} ({first['msg']})."
        raise ExtractionError(message) from error

    # A recipe without content is useless for export, so treat it as a failure.
    if not recipe.ingredients and not recipe.steps:
        raise ExtractionError("The Recipe has neither ingredients nor steps.")
    return recipe


class RecipePlugin:
    """Extraction plugin for the category "recipes" (script-based, JSON-LD)."""

    category = "recipes"

    def extract(self, snapshot: dict[str, Any]) -> Recipe:
        """
        Build a validated `Recipe` from the snapshot's JSON-LD.

        Raises:
            ExtractionError: if there is no Recipe node, or what it contains is not
                a usable recipe (no name, or neither ingredients nor steps).
        """
        json_ld = snapshot.get("jsonLd")
        node = _find_recipe(json_ld if isinstance(json_ld, list) else [])
        if node is None:
            raise ExtractionError("No schema.org Recipe found in the page data.")
        return recipe_from_node(node)
