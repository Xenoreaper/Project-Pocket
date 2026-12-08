"""
Tests for the recipe exporters and the Mealie push client.

The format tests are pure (no network, no database). The push tests use
`httpx.MockTransport`, so they never contact a real Mealie instance (AGENTS.md
§6).
"""

import csv
import io
import json
from typing import Any

import httpx
import pytest

from app.config import Settings
from app.exporters.mealie import mealie_recipe_json, to_mealie_recipe
from app.exporters.mealie_client import MealieError, MealieNotConfiguredError, push_recipe
from app.exporters.recipe_csv import COLUMNS, render_recipe_csv
from app.extraction.recipe import Recipe, RecipeStep


def make_recipe(**overrides: Any) -> Recipe:
    """A complete recipe; each test overrides only the fields it cares about."""
    values: dict[str, Any] = {
        "name": "Tomato Soup",
        "description": "A simple soup.",
        "image": "https://example.com/soup.jpg",
        "ingredients": ["2 tomatoes", "1 onion"],
        "steps": [RecipeStep(text="Chop the onion."), RecipeStep(text="Simmer.")],
        "recipe_yield": "4",
        "prep_time": "PT10M",
        "cook_time": "PT20M",
        "total_time": "PT30M",
    }
    values.update(overrides)
    return Recipe(**values)


def mealie_settings(**overrides: Any) -> Settings:
    """Settings with a configured Mealie instance, as an operator's .env provides."""
    values: dict[str, Any] = {
        "mealie_url": "https://mealie.example.org",
        "mealie_token": "pkt_secret",
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)


# --------------------------------------------------------------------------- #
# schema.org / Mealie JSON
# --------------------------------------------------------------------------- #


def test_mealie_export_maps_every_field() -> None:
    """All values become schema.org names, and the source URL/tags are included."""
    data = to_mealie_recipe(
        make_recipe(),
        source_url="https://example.com/soup",
        tags=["quick", "soup"],
    )

    assert data == {
        "@context": "https://schema.org",
        "@type": "Recipe",
        "name": "Tomato Soup",
        "description": "A simple soup.",
        "image": "https://example.com/soup.jpg",
        "recipeIngredient": ["2 tomatoes", "1 onion"],
        "recipeInstructions": [
            {"@type": "HowToStep", "text": "Chop the onion."},
            {"@type": "HowToStep", "text": "Simmer."},
        ],
        "recipeYield": "4",
        "prepTime": "PT10M",
        "cookTime": "PT20M",
        "totalTime": "PT30M",
        "url": "https://example.com/soup",
        "keywords": "quick, soup",
    }


def test_mealie_export_omits_empty_optional_fields() -> None:
    """A minimal recipe stays minimal; consumers do not have to filter nulls."""
    data = to_mealie_recipe(
        make_recipe(
            description=None,
            image=None,
            steps=[],
            recipe_yield=None,
            prep_time=None,
            cook_time=None,
            total_time=None,
        )
    )

    assert data == {
        "@context": "https://schema.org",
        "@type": "Recipe",
        "name": "Tomato Soup",
        "recipeIngredient": ["2 tomatoes", "1 onion"],
    }


def test_sections_become_howto_sections_without_losing_order() -> None:
    """Consecutive steps share one section; a later repeat starts a new one."""
    data = to_mealie_recipe(
        make_recipe(
            steps=[
                RecipeStep(text="Gather everything."),
                RecipeStep(text="Brown the beef.", section="Sauce"),
                RecipeStep(text="Add tomatoes.", section="Sauce"),
                RecipeStep(text="Boil the pasta."),
                RecipeStep(text="Season.", section="Sauce"),
            ]
        )
    )

    assert data["recipeInstructions"] == [
        {"@type": "HowToStep", "text": "Gather everything."},
        {
            "@type": "HowToSection",
            "name": "Sauce",
            "itemListElement": [
                {"@type": "HowToStep", "text": "Brown the beef."},
                {"@type": "HowToStep", "text": "Add tomatoes."},
            ],
        },
        {"@type": "HowToStep", "text": "Boil the pasta."},
        {
            "@type": "HowToSection",
            "name": "Sauce",
            "itemListElement": [{"@type": "HowToStep", "text": "Season."}],
        },
    ]


def test_mealie_json_is_readable_and_keeps_unicode() -> None:
    """The downloaded file should show umlauts, not `\\u00e4` escapes."""
    text = mealie_recipe_json(make_recipe(name="Käsespätzle"))

    assert "Käsespätzle" in text
    assert json.loads(text)["name"] == "Käsespätzle"


# --------------------------------------------------------------------------- #
# CSV
# --------------------------------------------------------------------------- #


def test_csv_has_a_header_and_exactly_one_row() -> None:
    """The recipe's lists are joined; missing values become empty cells."""
    text = render_recipe_csv(
        make_recipe(),
        source_url="https://example.com/soup",
        tags=["quick", "soup"],
    )
    reader = csv.DictReader(io.StringIO(text))
    rows = list(reader)

    assert reader.fieldnames == COLUMNS
    assert len(rows) == 1
    row = rows[0]
    assert row["name"] == "Tomato Soup"
    assert row["description"] == "A simple soup."
    assert row["recipeYield"] == "4"
    assert row["prepTime"] == "PT10M"
    assert row["cookTime"] == "PT20M"
    assert row["totalTime"] == "PT30M"
    assert row["ingredients"] == "2 tomatoes | 1 onion"
    assert row["steps"] == "Chop the onion. | Simmer."
    assert row["url"] == "https://example.com/soup"
    assert row["tags"] == "quick | soup"


def test_csv_keeps_section_names_and_quotes_special_characters() -> None:
    """Sections stay visible, and commas/quotes are escaped by the csv module."""
    text = render_recipe_csv(
        make_recipe(
            description='A "simple", soup',
            steps=[RecipeStep(text="Brown the beef.", section="Sauce")],
        )
    )
    row = list(csv.DictReader(io.StringIO(text)))[0]

    assert row["description"] == 'A "simple", soup'
    assert row["steps"] == "Sauce: Brown the beef."


# --------------------------------------------------------------------------- #
# Mealie push client
# --------------------------------------------------------------------------- #


def test_push_refuses_without_configuration() -> None:
    """An unconfigured server must not try to reach anything."""
    with pytest.raises(MealieNotConfiguredError):
        push_recipe(Settings(_env_file=None), {"name": "Soup"})


def test_push_posts_the_export_to_mealie() -> None:
    """The request carries the JSON string, tags flag, source URL and token."""
    recipe = {"@type": "Recipe", "name": "Soup"}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert str(request.url) == "https://mealie.example.org/api/recipes/create/html-or-json"
        assert request.headers["Authorization"] == "Bearer pkt_secret"
        body = json.loads(request.content)
        assert json.loads(body["data"]) == recipe
        assert body["includeTags"] is True
        assert body["includeCategories"] is False
        assert body["url"] == "https://example.com/soup"
        return httpx.Response(201, json="tomato-soup")

    slug = push_recipe(
        mealie_settings(),
        recipe,
        source_url="https://example.com/soup",
        transport=httpx.MockTransport(handler),
    )

    assert slug == "tomato-soup"


def test_push_reports_mealies_own_error_message() -> None:
    """A refusal becomes a readable message and never echoes the response body."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"detail": {"message": "Recipe already exists"}})

    with pytest.raises(MealieError) as caught:
        push_recipe(mealie_settings(), {"name": "Soup"}, transport=httpx.MockTransport(handler))

    assert "Recipe already exists" in str(caught.value)


def test_push_reports_an_unreachable_instance() -> None:
    """Network errors are wrapped in the error type the API turns into a 502."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    with pytest.raises(MealieError, match="could not be reached"):
        push_recipe(mealie_settings(), {"name": "Soup"}, transport=httpx.MockTransport(handler))


def test_push_rejects_an_unexpected_answer() -> None:
    """Mealie must return a slug string, not an object or an empty value."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(201, json={"slug": "tomato-soup"})

    with pytest.raises(MealieError, match="unexpected answer"):
        push_recipe(mealie_settings(), {"name": "Soup"}, transport=httpx.MockTransport(handler))


def test_push_handles_a_non_json_error_response() -> None:
    """An HTML error page must not leak into the user's message."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="<html>Internal error</html>")

    with pytest.raises(MealieError) as caught:
        push_recipe(mealie_settings(), {"name": "Soup"}, transport=httpx.MockTransport(handler))

    assert str(caught.value) == "Mealie answered with HTTP 500."


def test_push_handles_a_non_json_success_response() -> None:
    """A malformed success answer is reported, not parsed as a slug."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(201, text="not json")

    with pytest.raises(MealieError, match="unexpected answer"):
        push_recipe(mealie_settings(), {"name": "Soup"}, transport=httpx.MockTransport(handler))


def test_csv_neutralizes_spreadsheet_formulas() -> None:
    """Recipe text from a web page must not become an executable formula."""
    text = render_recipe_csv(
        make_recipe(name='=HYPERLINK("https://evil.example")', ingredients=["+1 onion"])
    )
    row = list(csv.DictReader(io.StringIO(text)))[0]

    assert row["name"].startswith("'=")
    assert row["ingredients"] == "'+1 onion"
