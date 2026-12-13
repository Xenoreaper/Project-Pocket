"""
Tests for the list summary of issue #50: `recipeSource`, `recipeProblems` and
`extractionError` on every item of GET /api/items, plus the amount heuristic.
"""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session

from app.extraction.summary import has_amount, recipe_summary
from app.models import SavedItem
from tests.test_edit import edited
from tests.test_items import page, recipe_page, run_worker

Headers = dict[str, str]

# The same example lines are tested in apps/web/src/itemFormat.test.ts (hasAmount).
# Keep both tables identical: the two heuristics must give the same answer.
AMOUNT_CASES = [
    ("200 g flour", True),
    ("2 eggs", True),
    ("½ cup sugar", True),
    ("1¼ cups milk", True),
    ("¾ tsp salt", True),
    ("⅓ cup oil", True),
    ("⅞ cup water", True),
    ("a pinch of salt", False),
    ("salt and pepper", False),
    ("", False),
]


@pytest.fixture
def anna(register_and_login: Callable[[str], Headers]) -> Headers:
    """Return the auth header of a test user."""
    return register_and_login("anna")


def listed(client: TestClient, headers: Headers) -> dict[str, Any]:
    """Return the only item of the list (every test creates just one)."""
    items = client.get("/api/items", headers=headers).json()["items"]
    assert len(items) == 1
    return dict(items[0])


def stored_data(engine: Engine, item_id: str) -> dict[str, Any]:
    """Return a copy of the stored recipe JSON of an item."""
    with Session(engine) as session:
        stored = session.get(SavedItem, item_id)
        assert stored is not None
        return dict(stored.extraction_data or {})


def set_row(engine: Engine, item_id: str, **fields: Any) -> None:
    """Overwrite columns of a stored item directly (a state the API cannot create)."""
    with Session(engine) as session:
        item = session.get(SavedItem, item_id)
        assert item is not None
        for name, value in fields.items():
            setattr(item, name, value)
        session.add(item)
        session.commit()


def extracted_item(client: TestClient, headers: Headers, engine: Engine) -> str:
    """Upload a recipe page, let the worker extract it and return the item ID."""
    item_id = str(client.post("/api/items", json=recipe_page(), headers=headers).json()["id"])
    run_worker(engine)
    return item_id


@pytest.mark.parametrize(("line", "expected"), AMOUNT_CASES)
def test_has_amount_heuristic(line: str, expected: bool) -> None:
    """A digit or a unicode fraction counts as an amount; plain words do not."""
    assert has_amount(line) is expected


def test_pending_item_has_an_empty_summary(client: TestClient, anna: Headers) -> None:
    """Before the worker ran there is no recipe, no error and no problems."""
    client.post("/api/items", json=recipe_page(), headers=anna)

    item = listed(client, anna)

    assert item["extractionStatus"] == "pending"
    assert item["recipeSource"] is None
    assert item["recipeProblems"] == []
    assert item["extractionError"] is None


def test_ok_item_reports_script_source_and_no_problems(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """A complete recipe from the page's JSON-LD has source "script" and no problems."""
    extracted_item(client, anna, engine)

    item = listed(client, anna)

    assert item["extractionStatus"] == "ok"
    assert item["recipeSource"] == "script"
    assert item["recipeProblems"] == []
    assert item["extractionError"] is None


def test_ok_item_lists_what_is_missing(client: TestClient, anna: Headers, engine: Engine) -> None:
    """Missing steps, ingredients or amounts show up as problem codes."""
    item_id = extracted_item(client, anna, engine)
    data = stored_data(engine, item_id)

    set_row(
        engine,
        item_id,
        extraction_data={**data, "steps": [], "ingredients": ["200 g flour", "some salt"]},
    )
    assert listed(client, anna)["recipeProblems"] == ["no_steps", "missing_amounts"]

    set_row(engine, item_id, extraction_data={**data, "ingredients": []})
    assert "no_ingredients" in listed(client, anna)["recipeProblems"]


def test_llm_source_is_reported(client: TestClient, anna: Headers, engine: Engine) -> None:
    """A recipe guessed by the LLM fallback says so."""
    item_id = extracted_item(client, anna, engine)
    set_row(engine, item_id, extraction_data={**stored_data(engine, item_id), "source": "llm"})

    assert listed(client, anna)["recipeSource"] == "llm"


def test_done_item_reports_manual_source(client: TestClient, anna: Headers, engine: Engine) -> None:
    """An edited recipe has status "done" and source "manual"."""
    item_id = extracted_item(client, anna, engine)
    client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    item = listed(client, anna)

    assert item["extractionStatus"] == "done"
    assert item["recipeSource"] == "manual"
    assert item["recipeProblems"] == []


def test_failed_item_exposes_the_reason(client: TestClient, anna: Headers, engine: Engine) -> None:
    """A failed extraction shows its short reason and has no recipe summary."""
    client.post("/api/items", json=page(), headers=anna)
    run_worker(engine)

    item = listed(client, anna)

    assert item["extractionStatus"] == "failed"
    assert item["extractionError"]
    assert item["recipeSource"] is None
    assert item["recipeProblems"] == []


def test_never_extracted_item_has_an_empty_summary(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """An item from before extraction existed (status null) has no summary."""
    item_id = extracted_item(client, anna, engine)
    set_row(engine, item_id, extraction_status=None, extraction_data=None)

    item = listed(client, anna)

    assert item["extractionStatus"] is None
    assert item["recipeSource"] is None
    assert item["recipeProblems"] == []
    assert item["extractionError"] is None


def test_the_error_is_hidden_unless_the_item_failed(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """A stale error text never shows on an item that is not failed."""
    item_id = extracted_item(client, anna, engine)
    set_row(engine, item_id, extraction_error="old reason")

    assert listed(client, anna)["extractionError"] is None


def test_summary_is_empty_without_a_usable_recipe() -> None:
    """Statuses without a recipe, and missing data, give an empty summary and never raise."""
    assert recipe_summary("failed", {"source": "script", "steps": [], "ingredients": []}) == (
        None,
        [],
    )
    assert recipe_summary("not_applicable", None) == (None, [])
    assert recipe_summary(None, None) == (None, [])
    assert recipe_summary("ok", None) == (None, [])


def test_summary_copes_with_odd_stored_json() -> None:
    """Wrong types inside the stored JSON count as missing parts instead of raising."""
    assert recipe_summary("ok", {"source": "script", "steps": "x", "ingredients": 3}) == (
        "script",
        ["no_steps", "no_ingredients"],
    )


def test_unknown_source_falls_back_by_status() -> None:
    """An unknown source is dropped for "ok" and read as "manual" for "done"."""
    data = {"source": "magic", "steps": [{"text": "x"}], "ingredients": ["1 egg"]}

    assert recipe_summary("ok", data) == (None, [])
    assert recipe_summary("done", data) == ("manual", [])
