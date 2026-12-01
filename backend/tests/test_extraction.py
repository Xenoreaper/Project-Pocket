"""Tests for the extraction plugins: JSON-LD shapes, failures and the registry."""

import json
from pathlib import Path
from typing import Any

import pytest

from app.extraction import PLUGINS, run_extraction
from app.extraction.base import ExtractionError
from app.extraction.recipe import RecipePlugin

FIXTURES = Path(__file__).parent / "fixtures"


def load(name: str) -> list[Any]:
    """Read a JSON-LD fixture (a list of blocks, like `snapshot.jsonLd`)."""
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def snapshot(json_ld: list[Any]) -> dict[str, Any]:
    """Wrap JSON-LD blocks in the snapshot shape the extension sends."""
    return {"jsonLd": json_ld, "text": "", "capturedAt": "2026-11-01T10:00:00Z", "truncated": False}


def test_single_recipe_is_extracted_and_cleaned() -> None:
    """Lists, HowToSteps, plain steps, HTML entities and whitespace are normalised."""
    recipe = RecipePlugin().extract(snapshot(load("recipe_single.json")))

    assert recipe.name == "Tomato Soup"
    assert recipe.description == "A simple soup & a classic."
    assert recipe.image == "https://example.com/soup-16x9.jpg"
    assert recipe.recipe_yield == "4"
    assert (recipe.prep_time, recipe.cook_time, recipe.total_time) == ("PT10M", "PT1H", "PT1H10M")
    assert recipe.ingredients[-1] == "salt"
    assert [step.text for step in recipe.steps] == [
        "Fry the onion.",
        "Add tomatoes and stock; simmer for 45 minutes.",
        "Blend until smooth.",
    ]


def test_recipe_inside_graph_with_list_type_and_sections() -> None:
    """`@graph`, `@type` as a list, ImageObject, numeric yield and HowToSection all work."""
    recipe = RecipePlugin().extract(snapshot(load("recipe_graph.json")))

    assert recipe.name == "Lasagne"
    assert recipe.image == "https://example.org/lasagne.jpg"
    assert recipe.recipe_yield == "6"
    assert recipe.total_time == "P0DT1H30M"
    assert [(step.section, step.text) for step in recipe.steps] == [
        ("Sauce", "Brown the beef."),
        ("Sauce", "Add tomatoes and simmer."),
        ("Assembly", "Layer sauce, sheets and bechamel; bake 30 minutes."),
    ]


def test_recipe_in_a_nested_list_with_full_type_url() -> None:
    """A list inside the list and a URL-style `@type` are still found."""
    node = {"@type": "https://schema.org/Recipe", "name": "Toast", "recipeIngredient": "bread"}

    recipe = RecipePlugin().extract(snapshot([[{"@type": "WebSite"}, node]]))

    assert recipe.ingredients == ["bread"]


def test_instructions_as_one_text_become_steps_per_line() -> None:
    """Some sites put all steps into one string separated by line breaks."""
    text = "Boil water.\n\nAdd tea.<br>Wait."
    node = {"@type": "Recipe", "name": "Tea", "recipeInstructions": text}

    recipe = RecipePlugin().extract(snapshot([node]))

    assert [step.text for step in recipe.steps] == ["Boil water.", "Add tea.", "Wait."]


def test_missing_optional_fields_are_none() -> None:
    """A recipe with only a name and ingredients is valid; the rest stays empty."""
    node = {"@type": "Recipe", "name": "Water", "recipeIngredient": ["water"]}

    recipe = RecipePlugin().extract(snapshot([node]))

    assert recipe.steps == []
    assert recipe.image is None
    assert recipe.recipe_yield is None
    assert recipe.total_time is None


def test_invalid_duration_is_dropped() -> None:
    """A malformed time becomes None instead of failing the whole recipe."""
    node = {
        "@type": "Recipe",
        "name": "Cake",
        "recipeIngredient": ["flour"],
        "prepTime": "about an hour",
        "cookTime": "PT",
        "totalTime": 90,
    }

    recipe = RecipePlugin().extract(snapshot([node]))

    assert (recipe.prep_time, recipe.cook_time, recipe.total_time) == (None, None, None)


@pytest.mark.parametrize(
    ("json_ld", "message"),
    [
        pytest.param([], "No schema.org Recipe", id="no-json-ld"),
        pytest.param([{"@type": "Article", "name": "News"}], "No schema.org Recipe", id="article"),
        pytest.param(["text", 42, None], "No schema.org Recipe", id="not-objects"),
        pytest.param([{"@type": "Recipe", "recipeIngredient": ["x"]}], "invalid", id="no-name"),
        pytest.param([{"@type": "Recipe", "name": "Empty"}], "neither", id="no-content"),
        pytest.param(
            [
                {
                    "@type": "Recipe",
                    "name": "Odd",
                    "recipeIngredient": [{}, "", None, True],
                    "recipeInstructions": {},
                }
            ],
            "neither ingredients",
            id="malformed-fields",
        ),
    ],
)
def test_unusable_data_raises_extraction_error(json_ld: list[Any], message: str) -> None:
    """Missing or malformed recipes raise the plugin's own error type."""
    with pytest.raises(ExtractionError, match=message):
        RecipePlugin().extract(snapshot(json_ld))


def test_missing_json_ld_key_fails_cleanly() -> None:
    """A snapshot without `jsonLd` (or with a wrong type) is a failure, not a crash."""
    with pytest.raises(ExtractionError):
        RecipePlugin().extract({})
    with pytest.raises(ExtractionError):
        RecipePlugin().extract({"jsonLd": "oops"})


def test_run_extraction_ok_failed_and_not_applicable() -> None:
    """The runner maps plugin results to the three stored states."""
    ok = run_extraction("recipes", snapshot(load("recipe_single.json")))
    failed = run_extraction("recipes", snapshot([]))
    other = run_extraction("custom:abc", snapshot(load("recipe_single.json")))

    assert (ok.status, ok.error) == ("ok", None)
    assert ok.data is not None
    assert failed.status == "failed" and failed.data is None and failed.error
    assert (other.status, other.data, other.error) == ("not_applicable", None, None)


def test_run_extraction_survives_a_crashing_plugin(monkeypatch: pytest.MonkeyPatch) -> None:
    """A bug in a plugin becomes a stored failure with a generic message."""

    class Broken:
        category = "recipes"

        def extract(self, snapshot: dict[str, Any]) -> Any:
            raise RuntimeError("secret internal detail")

    monkeypatch.setitem(PLUGINS, "recipes", Broken())

    outcome = run_extraction("recipes", snapshot([]))

    assert outcome.status == "failed"
    assert outcome.error == "Unexpected extraction error."


def test_registry_maps_categories_to_matching_plugins() -> None:
    """Every plugin is registered under the category it declares."""
    assert all(category == plugin.category for category, plugin in PLUGINS.items())
    assert "recipes" in PLUGINS
