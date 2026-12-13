"""
Tests for editing (issue #10): PATCH /api/items/{id}, PUT /api/items/{id}/recipe and
the protection of a confirmed ("done") recipe against uploads, the worker and
"extract again". No network; the worker is called directly like in test_worker.py.
"""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session

from app.extraction import worker
from app.extraction.worker import process_pending_once
from app.models import SavedItem
from tests.test_items import page, recipe_page, run_worker

Headers = dict[str, str]


@pytest.fixture
def anna(register_and_login: Callable[[str], Headers]) -> Headers:
    """Return the auth header of a first test user."""
    return register_and_login("anna")


@pytest.fixture
def ben(register_and_login: Callable[[str], Headers]) -> Headers:
    """Return the auth header of a second test user."""
    return register_and_login("ben")


def edited(**overrides: Any) -> dict[str, Any]:
    """Build a valid body for PUT /recipe (camelCase, like the web app sends it)."""
    body: dict[str, Any] = {
        "name": "My Soup",
        "description": "  Better than the original. ",
        "image": "https://example.org/soup.jpg",
        "ingredients": ["2 kg tomatoes", " 1 onion "],
        "steps": [{"text": "Chop.", "section": None}, {"text": "Simmer.", "section": "Cook"}],
        "recipeYield": "4 servings",
        "prepTime": "PT10M",
        "cookTime": "PT1H",
        "totalTime": None,
    }
    body.update(overrides)
    return body


@pytest.fixture
def make_item(client: TestClient, engine: Engine) -> Callable[..., str]:
    """Return a helper that uploads a recipe page (and runs the worker) and gives its ID."""

    def create(headers: Headers, extracted: bool = True, **overrides: Any) -> str:
        """Upload a recipe page, optionally let the worker extract it, return the item ID."""
        created = client.post("/api/items", json=recipe_page(**overrides), headers=headers).json()
        if extracted:
            run_worker(engine)
        return str(created["id"])

    return create


def status_of(client: TestClient, headers: Headers, item_id: str) -> dict[str, Any]:
    """Return the body of GET /recipe."""
    return client.get(f"/api/items/{item_id}/recipe", headers=headers).json()  # type: ignore[no-any-return]


# --- PUT /recipe -------------------------------------------------------------------


def test_put_recipe_stores_it_and_marks_it_done(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """A manual edit is cleaned, stored, marked "done" and flagged as source "manual"."""
    item_id = make_item(anna)

    response = client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "done"
    assert body["recipe"]["name"] == "My Soup"
    assert body["recipe"]["source"] == "manual"
    # Text is trimmed.
    assert body["recipe"]["description"] == "Better than the original."
    assert body["recipe"]["ingredients"] == ["2 kg tomatoes", "1 onion"]
    # The same answer comes back from GET and from the item list.
    assert status_of(client, anna, item_id) == body
    listed = client.get("/api/items", headers=anna).json()["items"][0]
    assert listed["extractionStatus"] == "done"


def test_put_recipe_creates_a_recipe_for_a_failed_item(
    client: TestClient, engine: Engine, anna: Headers
) -> None:
    """A page without recipe data (status "failed") can get a hand-written recipe."""
    # `page()` has a Recipe node without content, so the extraction fails.
    item_id = client.post("/api/items", json=page(), headers=anna).json()["id"]
    run_worker(engine)
    assert status_of(client, anna, item_id)["status"] == "failed"

    response = client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    assert response.status_code == 200
    assert status_of(client, anna, item_id)["recipe"]["name"] == "My Soup"


def test_put_recipe_on_a_pending_item_beats_the_worker(
    make_item: Callable[..., str], client: TestClient, anna: Headers, engine: Engine
) -> None:
    """An edit saved before the worker ran is never overwritten by the extraction."""
    item_id = make_item(anna, extracted=False)

    client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    with Session(engine) as session:
        assert process_pending_once(session) is False  # nothing pending any more
    assert status_of(client, anna, item_id)["recipe"]["name"] == "My Soup"


def test_put_recipe_drops_a_result_that_is_still_being_extracted(
    make_item: Callable[..., str],
    client: TestClient,
    anna: Headers,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An edit during a running extraction wins: the worker's write needs "pending"."""
    item_id = make_item(anna, extracted=False)
    original = worker.run_extraction

    def edit_while_extracting(*args: Any, **kwargs: Any) -> Any:
        """Save the user's edit in the middle of the extraction."""
        client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)
        return original(*args, **kwargs)

    # `monkeypatch` swaps the function for this test only and restores it afterwards.
    monkeypatch.setattr(worker, "run_extraction", edit_while_extracting)
    with Session(engine) as session:
        process_pending_once(session)

    body = status_of(client, anna, item_id)
    assert body["status"] == "done"
    assert body["recipe"]["name"] == "My Soup"


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"ingredients": ["salt", "  "]}, "Ingredients must not be empty"),
        ({"steps": [{"text": "  ", "section": None}]}, "Steps must not be empty"),
        ({"image": "javascript:alert(1)"}, "http://"),
        ({"prepTime": "10 minutes"}, "Prep time must be an ISO 8601 duration"),
        ({"cookTime": "PT"}, "Cook time must be an ISO 8601 duration"),
        ({"totalTime": "soon"}, "Total time must be an ISO 8601 duration"),
        ({"name": "   "}, "needs a name"),
    ],
)
def test_put_recipe_rejects_invalid_content_readably(
    make_item: Callable[..., str],
    client: TestClient,
    anna: Headers,
    override: dict[str, Any],
    message: str,
) -> None:
    """Content problems answer 422 with a plain message, and change nothing."""
    item_id = make_item(anna)

    response = client.put(f"/api/items/{item_id}/recipe", json=edited(**override), headers=anna)

    assert response.status_code == 422
    assert message in response.json()["detail"]
    assert status_of(client, anna, item_id)["status"] == "ok"


def test_put_recipe_rejects_wrong_types_and_empty_name(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """Pydantic's own validation (the shared `Recipe` model) answers 422 as well."""
    item_id = make_item(anna)

    assert (
        client.put(f"/api/items/{item_id}/recipe", json=edited(name=""), headers=anna).status_code
        == 422
    )
    assert (
        client.put(
            f"/api/items/{item_id}/recipe", json=edited(ingredients="salt"), headers=anna
        ).status_code
        == 422
    )


def test_put_recipe_ignores_a_client_sent_source(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """The server decides the source; "llm" from the client becomes "manual"."""
    item_id = make_item(anna)

    body = client.put(
        f"/api/items/{item_id}/recipe", json=edited(source="llm"), headers=anna
    ).json()

    assert body["recipe"]["source"] == "manual"


def test_put_recipe_is_refused_for_other_categories(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """Only recipe pages have a recipe: 409 for e.g. DIY."""
    item_id = make_item(anna, extracted=False, category="diy", categoryLabel="DIY")

    response = client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    assert response.status_code == 409


def test_put_recipe_rejects_a_huge_recipe(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """A recipe over the size limit answers 413."""
    item_id = make_item(anna)

    response = client.put(
        f"/api/items/{item_id}/recipe", json=edited(ingredients=["x" * 1000] * 300), headers=anna
    )

    assert response.status_code == 413


def test_put_recipe_belongs_to_the_owner(
    make_item: Callable[..., str], client: TestClient, anna: Headers, ben: Headers
) -> None:
    """Other users and anonymous callers cannot edit; the answer is 404 like get_recipe."""
    item_id = make_item(anna)

    assert client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=ben).status_code == 404
    assert client.put("/api/items/nope/recipe", json=edited(), headers=anna).status_code == 404
    assert client.put(f"/api/items/{item_id}/recipe", json=edited()).status_code == 401
    assert status_of(client, anna, item_id)["status"] == "ok"


# --- PATCH /items/{id} ---------------------------------------------------------------


def test_patch_changes_tags_and_note(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """Tags are trimmed and de-duplicated ignoring case; the note is replaced."""
    item_id = make_item(anna)

    response = client.patch(
        f"/api/items/{item_id}",
        json={"tags": [" Soup", "soup", "", "winter"], "note": "Less salt"},
        headers=anna,
    )

    assert response.status_code == 200
    body = response.json()
    assert body["tags"] == ["Soup", "winter"]
    assert body["note"] == "Less salt"
    # The extraction is untouched.
    assert body["extractionStatus"] == "ok"


def test_patch_leaves_missing_fields_alone(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """Only the fields in the body change."""
    item_id = make_item(anna)

    body = client.patch(f"/api/items/{item_id}", json={"note": ""}, headers=anna).json()

    assert body["note"] == ""
    assert body["tags"] == ["quick"]


def test_patch_validates_limits(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """The same limits as the upload: 422 for too many or too long tags and a long note."""
    item_id = make_item(anna)
    url = f"/api/items/{item_id}"

    assert client.patch(url, json={"tags": ["a"] * 21}, headers=anna).status_code == 422
    assert client.patch(url, json={"tags": ["a" * 41]}, headers=anna).status_code == 422
    assert client.patch(url, json={"note": "x" * 5_001}, headers=anna).status_code == 422


def test_patch_belongs_to_the_owner(
    make_item: Callable[..., str], client: TestClient, anna: Headers, ben: Headers
) -> None:
    """404 for other users and unknown IDs, 401 without login."""
    item_id = make_item(anna)

    assert client.patch(f"/api/items/{item_id}", json={"note": "x"}, headers=ben).status_code == 404
    assert client.patch("/api/items/nope", json={"note": "x"}, headers=anna).status_code == 404
    assert client.patch(f"/api/items/{item_id}", json={"note": "x"}).status_code == 401


def test_patch_counts_as_the_newest_version(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """An older upload from the extension cannot overwrite a later edit in the web app."""
    item_id = make_item(anna)
    client.patch(f"/api/items/{item_id}", json={"note": "Edited in the web app"}, headers=anna)

    client.post("/api/items", json=recipe_page(note="Old note"), headers=anna)

    items = client.get("/api/items", headers=anna).json()["items"]
    assert items[0]["id"] == item_id
    assert items[0]["note"] == "Edited in the web app"


# --- Protection of a done recipe --------------------------------------------------------


def test_newer_upload_keeps_the_edited_recipe_but_updates_the_page(
    make_item: Callable[..., str], client: TestClient, anna: Headers, engine: Engine
) -> None:
    """The page's own fields update; recipe and status "done" stay, and nothing is queued."""
    item_id = make_item(anna)
    client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    response = client.post(
        "/api/items",
        json=recipe_page(title="Soup v2", updatedAt="2026-11-02T10:00:00Z"),
        headers=anna,
    )

    assert response.json()["title"] == "Soup v2"
    assert response.json()["extractionStatus"] == "done"
    body = status_of(client, anna, item_id)
    assert body["status"] == "done"
    assert body["recipe"]["name"] == "My Soup"
    with Session(engine) as session:
        assert process_pending_once(session) is False


def test_worker_never_picks_up_a_done_item(
    make_item: Callable[..., str], client: TestClient, anna: Headers, engine: Engine
) -> None:
    """Even an old-looking "done" row is skipped by the queue."""
    item_id = make_item(anna)
    client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    with Session(engine) as session:
        assert process_pending_once(session) is False
        stored = session.get(SavedItem, item_id)
        assert stored is not None
        assert stored.extraction_status == "done"


def test_extract_refuses_a_done_item_with_409(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """ "Extract again" must not silently throw away the user's edit."""
    item_id = make_item(anna)
    client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    response = client.post(f"/api/items/{item_id}/extract", headers=anna)

    assert response.status_code == 409
    assert "discard" in response.json()["detail"]
    body = status_of(client, anna, item_id)
    assert body["status"] == "done"
    assert body["recipe"]["name"] == "My Soup"


def test_extract_with_discard_edit_queues_the_page_again(
    make_item: Callable[..., str], client: TestClient, anna: Headers, engine: Engine
) -> None:
    """`?discard_edit=true` drops the edit; the worker then extracts the page again."""
    item_id = make_item(anna)
    client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    response = client.post(f"/api/items/{item_id}/extract?discard_edit=true", headers=anna)

    assert response.status_code == 200
    assert response.json()["extractionStatus"] == "pending"
    run_worker(engine)
    body = status_of(client, anna, item_id)
    assert body["status"] == "ok"
    assert body["recipe"]["name"] == "Tomato Soup"


def test_extract_without_an_edit_needs_no_flag(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """The flag only matters for "done" items; others queue as before."""
    item_id = make_item(anna)

    assert client.post(f"/api/items/{item_id}/extract", headers=anna).status_code == 200


def test_delete_removes_a_confirmed_done_item(
    make_item: Callable[..., str], client: TestClient, anna: Headers
) -> None:
    """DELETE (#19) also removes an item whose recipe the user edited ("done")."""
    item_id = make_item(anna)
    client.put(f"/api/items/{item_id}/recipe", json=edited(), headers=anna)

    assert client.delete(f"/api/items/{item_id}", headers=anna).status_code == 204
    assert client.get("/api/items", headers=anna).json()["total"] == 0
