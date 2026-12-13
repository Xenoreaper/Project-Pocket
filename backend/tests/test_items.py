"""Tests for syncing pages: upsert rules, privacy between users, limits and paging."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session, select

from app.api import items as items_module
from app.api.items import MAX_ITEM_BYTES
from app.extraction.worker import process_pending_once
from app.models import SavedItem, User, utc_now

Headers = dict[str, str]


def page(**overrides: Any) -> dict[str, Any]:
    """Build a valid upload in the JSON shape the extension sends."""
    body: dict[str, Any] = {
        "url": "https://example.com/soup",
        "title": "Soup",
        "category": "recipes",
        "categoryLabel": "Recipes",
        "tags": ["quick"],
        "note": "Try this",
        "snapshot": {
            "jsonLd": [{"@type": "Recipe"}],
            "text": "Boil water.",
            "capturedAt": "2026-11-01T10:00:00.000Z",
            "truncated": False,
        },
        "savedAt": "2026-11-01T10:00:00.000Z",
        "updatedAt": "2026-11-01T10:00:00.000Z",
    }
    body.update(overrides)
    return body


@pytest.fixture
def anna(register_and_login: Callable[[str], Headers]) -> Headers:
    """Return the auth header of a first test user."""
    return register_and_login("anna")


@pytest.fixture
def ben(register_and_login: Callable[[str], Headers]) -> Headers:
    """Return the auth header of a second test user."""
    return register_and_login("ben")


def test_endpoints_require_login(client: TestClient) -> None:
    """Neither reading nor writing works without a token."""
    assert client.get("/api/items").status_code == 401
    assert client.post("/api/items", json=page()).status_code == 401


def test_upload_creates_an_item_in_camel_case(client: TestClient, anna: Headers) -> None:
    """A new page returns 201 and JSON field names matching the TypeScript types."""
    response = client.post("/api/items", json=page(siteName="Example"), headers=anna)

    body = response.json()
    assert response.status_code == 201
    assert body["siteName"] == "Example"
    assert body["categoryLabel"] == "Recipes"
    assert body["updatedAt"] == "2026-11-01T10:00:00Z"
    assert "snapshot" not in body


def test_snapshot_is_stored_unchanged(client: TestClient, anna: Headers, engine: Engine) -> None:
    """M3 needs the snapshot in exactly the extension's format."""
    client.post("/api/items", json=page(), headers=anna)

    with Session(engine) as session:
        item = session.exec(select(SavedItem)).one()

    assert item.snapshot == page()["snapshot"]


def test_repeated_upload_does_not_duplicate(client: TestClient, anna: Headers) -> None:
    """A retry after a lost response returns the same item with status 200."""
    first = client.post("/api/items", json=page(), headers=anna)
    second = client.post("/api/items", json=page(), headers=anna)

    assert second.status_code == 200
    assert second.json()["id"] == first.json()["id"]
    assert client.get("/api/items", headers=anna).json()["total"] == 1


def test_newer_upload_overwrites(client: TestClient, anna: Headers) -> None:
    """The most recent edit wins, and optional fields can be cleared again."""
    client.post("/api/items", json=page(description="Old"), headers=anna)

    response = client.post(
        "/api/items",
        json=page(title="Better soup", updatedAt="2026-11-02T10:00:00Z"),
        headers=anna,
    )

    assert response.json()["title"] == "Better soup"
    assert response.json()["description"] is None


def test_older_upload_is_ignored(client: TestClient, anna: Headers) -> None:
    """A browser with an outdated copy cannot overwrite newer data."""
    client.post(
        "/api/items",
        json=page(title="Newest", updatedAt="2026-11-05T10:00:00Z"),
        headers=anna,
    )

    response = client.post(
        "/api/items",
        json=page(title="Stale", updatedAt="2026-11-03T10:00:00Z"),
        headers=anna,
    )

    assert response.status_code == 200
    assert response.json()["title"] == "Newest"


def test_timestamps_compare_across_time_zones(client: TestClient, anna: Headers) -> None:
    """11:00+02:00 is earlier than 10:00Z, despite the larger clock value."""
    client.post("/api/items", json=page(title="First"), headers=anna)

    response = client.post(
        "/api/items",
        json=page(title="Earlier", updatedAt="2026-11-01T11:00:00+02:00"),
        headers=anna,
    )

    assert response.json()["title"] == "First"


def test_update_keeps_the_earliest_saved_date(client: TestClient, anna: Headers) -> None:
    """A second browser's later first save does not change when it was first saved."""
    client.post("/api/items", json=page(), headers=anna)

    response = client.post(
        "/api/items",
        json=page(savedAt="2026-11-04T10:00:00Z", updatedAt="2026-11-04T10:00:00Z"),
        headers=anna,
    )

    assert response.json()["savedAt"] == "2026-11-01T10:00:00Z"


def test_users_cannot_see_each_others_items(
    client: TestClient, anna: Headers, ben: Headers
) -> None:
    """Each user's list contains only their own pages."""
    client.post("/api/items", json=page(title="Anna's"), headers=anna)

    assert client.get("/api/items", headers=ben).json() == {"items": [], "total": 0}
    assert client.get("/api/items", headers=anna).json()["total"] == 1


def test_same_url_is_separate_per_user(client: TestClient, anna: Headers, ben: Headers) -> None:
    """Ben's upload creates his own item and cannot change Anna's."""
    first = client.post("/api/items", json=page(title="Anna's"), headers=anna)

    second = client.post(
        "/api/items",
        json=page(title="Ben's", updatedAt="2026-11-02T10:00:00Z"),
        headers=ben,
    )

    assert second.status_code == 201
    assert second.json()["id"] != first.json()["id"]
    assert client.get("/api/items", headers=anna).json()["items"][0]["title"] == "Anna's"


def test_simultaneous_first_upload_becomes_an_update(
    client: TestClient,
    anna: Headers,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """If another request inserts the URL first, the unique constraint decides."""
    real_find = items_module._find_item
    calls = {"count": 0}

    def find_as_if_other_request_is_faster(session: Session, user_id: str, url: str):
        """Report "not found", then insert the row like a competing request."""
        calls["count"] += 1
        if calls["count"] > 1:
            return real_find(session, user_id, url)
        with Session(engine) as other:
            user = other.exec(select(User)).one()
            other.add(
                SavedItem(
                    user_id=user.id,
                    url=url,
                    title="From the other browser",
                    category="recipes",
                    category_label="Recipes",
                    snapshot={},
                    saved_at=utc_now(),
                    updated_at=utc_now(),
                )
            )
            other.commit()
        return None

    monkeypatch.setattr(items_module, "_find_item", find_as_if_other_request_is_faster)

    response = client.post("/api/items", json=page(), headers=anna)

    assert response.status_code == 200
    with Session(engine) as session:
        assert len(session.exec(select(SavedItem)).all()) == 1


def test_oversized_upload_is_rejected(client: TestClient, anna: Headers) -> None:
    """A page above the limit is refused and nothing is stored."""
    snapshot = {**page()["snapshot"], "text": "x" * MAX_ITEM_BYTES}

    response = client.post("/api/items", json=page(snapshot=snapshot), headers=anna)

    assert response.status_code == 413
    assert client.get("/api/items", headers=anna).json()["total"] == 0


def test_size_limit_counts_bytes_not_characters(client: TestClient, anna: Headers) -> None:
    """Multi-byte text takes more space than its character count suggests."""
    snapshot = {**page()["snapshot"], "text": "ä" * (MAX_ITEM_BYTES // 2 + 1)}

    assert client.post("/api/items", json=page(snapshot=snapshot), headers=anna).status_code == 413


def test_custom_category_is_accepted(client: TestClient, anna: Headers) -> None:
    """Custom categories arrive with the label the web app will display."""
    body = page(category="custom:1234-abcd", categoryLabel="Weekend")

    response = client.post("/api/items", json=body, headers=anna)

    assert response.status_code == 201
    assert response.json()["categoryLabel"] == "Weekend"


@pytest.mark.parametrize(
    "overrides",
    [
        pytest.param({"category": "unknown"}, id="unknown-category"),
        pytest.param({"category": "custom:has space"}, id="bad-custom-category"),
        pytest.param({"title": ""}, id="empty-title"),
        pytest.param({"tags": ["x" * 41]}, id="tag-too-long"),
        pytest.param({"tags": [str(n) for n in range(21)]}, id="too-many-tags"),
        pytest.param({"note": "x" * 5001}, id="note-too-long"),
        pytest.param({"updatedAt": "2026-11-01T10:00:00"}, id="no-time-zone"),
        pytest.param({"snapshot": {"text": "missing fields"}}, id="bad-snapshot"),
    ],
)
def test_invalid_uploads_are_rejected(
    client: TestClient, anna: Headers, overrides: dict[str, Any]
) -> None:
    """Uploads breaking the shared data rules answer 422."""
    assert client.post("/api/items", json=page(**overrides), headers=anna).status_code == 422


def test_list_is_paged_and_newest_first(client: TestClient, anna: Headers) -> None:
    """Paging walks through all items in a stable order."""
    for day in range(1, 4):
        timestamp = f"2026-11-0{day}T10:00:00Z"
        client.post(
            "/api/items",
            json=page(url=f"https://example.com/{day}", savedAt=timestamp, updatedAt=timestamp),
            headers=anna,
        )

    first = client.get("/api/items", params={"limit": 2}, headers=anna).json()
    second = client.get("/api/items", params={"limit": 2, "offset": 2}, headers=anna).json()

    assert first["total"] == 3
    assert [item["url"][-1] for item in first["items"]] == ["3", "2"]
    assert [item["url"][-1] for item in second["items"]] == ["1"]


@pytest.mark.parametrize("params", [{"limit": 0}, {"limit": 201}, {"offset": -1}])
def test_list_rejects_bad_paging(client: TestClient, anna: Headers, params: dict[str, int]) -> None:
    """Limits protect the server from accidentally huge responses."""
    assert client.get("/api/items", params=params, headers=anna).status_code == 422


# --- Filters, search and sorting (#8) -------------------------------------------------


def upload(client: TestClient, headers: Headers, name: str, **overrides: Any) -> None:
    """Upload a page whose URL and title come from `name`."""
    body = page(url=f"https://example.com/{name}", title=name, **overrides)
    assert client.post("/api/items", json=body, headers=headers).status_code in (200, 201)


def saved(day: int) -> dict[str, str]:
    """Upload dates for a given day of November 2026."""
    stamp = f"2026-11-{day:02d}T10:00:00Z"
    return {"savedAt": stamp, "updatedAt": stamp}


def titles(client: TestClient, headers: Headers, **params: Any) -> list[str]:
    """List titles for the given query parameters."""
    response = client.get("/api/items", params=params, headers=headers)
    assert response.status_code == 200
    return [item["title"] for item in response.json()["items"]]


@pytest.fixture
def stocked(client: TestClient, anna: Headers) -> Headers:
    """Anna's pocket: three pages with different dates, titles, categories and tags."""
    upload(client, anna, "Pasta", tags=["Dinner", "Quick"], note="with garlic", **saved(2))
    upload(client, anna, "apple pie", tags=["dessert"], note="", **saved(1))
    shelf_tags = ["wood", "100%"]
    upload(client, anna, "Shelf", category="diy", categoryLabel="DIY", tags=shelf_tags, **saved(3))
    return anna


def test_filter_params_default_to_newest_first_unfiltered(
    client: TestClient, stocked: Headers
) -> None:
    """Without the new parameters the answer is the old one."""
    assert titles(client, stocked) == ["Shelf", "Pasta", "apple pie"]


def test_sort_orders(client: TestClient, stocked: Headers) -> None:
    """Newest, oldest and title (case-insensitive A to Z)."""
    assert titles(client, stocked, sort="newest") == ["Shelf", "Pasta", "apple pie"]
    assert titles(client, stocked, sort="oldest") == ["apple pie", "Pasta", "Shelf"]
    assert titles(client, stocked, sort="title") == ["apple pie", "Pasta", "Shelf"]
    assert client.get("/api/items", params={"sort": "random"}, headers=stocked).status_code == 422


def test_category_filter(client: TestClient, stocked: Headers) -> None:
    """Only items of the chosen category."""
    assert titles(client, stocked, category="diy") == ["Shelf"]
    assert titles(client, stocked, category="lyrics") == []


def test_tag_filter_ignores_case_and_needs_the_whole_tag(
    client: TestClient, stocked: Headers
) -> None:
    """A tag filter finds "Dinner" with "dinner", but not with "din"."""
    assert titles(client, stocked, tag="dinner") == ["Pasta"]
    assert titles(client, stocked, tag="QUICK") == ["Pasta"]
    assert titles(client, stocked, tag="din") == []


def test_search_covers_title_url_note_and_tags(client: TestClient, stocked: Headers) -> None:
    """The search text may match any of the four fields, in any letter case."""
    assert titles(client, stocked, q="APPLE") == ["apple pie"]  # title
    assert titles(client, stocked, q="example.com/shelf") == ["Shelf"]  # URL
    assert titles(client, stocked, q="GARLIC") == ["Pasta"]  # note
    assert titles(client, stocked, q="desser") == ["apple pie"]  # part of a tag


def test_search_treats_wildcards_literally(client: TestClient, stocked: Headers) -> None:
    """% and _ are ordinary characters, not LIKE wildcards."""
    assert titles(client, stocked, q="100%") == ["Shelf"]
    assert titles(client, stocked, q="%") == ["Shelf"]
    assert titles(client, stocked, q="_") == []


def test_filters_combine_and_total_counts_matches(client: TestClient, anna: Headers) -> None:
    """All filters are ANDed; `total` and paging follow the filtered set."""
    for day in range(1, 4):
        upload(client, anna, f"Soup {day}", tags=["soup"], **saved(day))
    upload(client, anna, "Soup salad", tags=["salad"], **saved(4))

    params: dict[str, Any] = {"q": "soup", "tag": "soup", "limit": 2}
    first = client.get("/api/items", params=params, headers=anna).json()
    assert first["total"] == 3
    assert len(first["items"]) == 2
    second = client.get("/api/items", params={**params, "offset": 2}, headers=anna).json()
    assert [item["title"] for item in second["items"]] == ["Soup 1"]
    none = client.get(
        "/api/items", params={"q": "soup", "tag": "salad", "category": "diy"}, headers=anna
    )
    assert none.json() == {"items": [], "total": 0}


def test_filters_never_show_other_users_items(
    client: TestClient, stocked: Headers, ben: Headers
) -> None:
    """Ben searches for Anna's words and finds nothing; facets are private too."""
    upload(client, ben, "Ben page", tags=["ben-only"])
    assert titles(client, ben, q="pasta") == []
    assert titles(client, ben, tag="dinner") == []
    assert titles(client, ben, category="diy") == []
    facets = client.get("/api/items/facets", headers=ben).json()
    assert facets["tags"] == ["ben-only"]


def test_facets_list_categories_and_tags_once(client: TestClient, stocked: Headers) -> None:
    """Tags are de-duplicated ignoring case and sorted; categories carry their label."""
    upload(client, stocked, "Second", tags=["dinner"])
    facets = client.get("/api/items/facets", headers=stocked).json()
    assert facets["tags"] == ["100%", "dessert", "Dinner", "Quick", "wood"]
    assert facets["categories"] == [
        {"id": "diy", "label": "DIY"},
        {"id": "recipes", "label": "Recipes"},
    ]


def test_facets_require_login(client: TestClient) -> None:
    """Like every item endpoint."""
    assert client.get("/api/items/facets").status_code == 401


# --- Extraction (M3): the upload queues it, the background worker extracts it ------

RECIPE_LD = {
    "@type": "Recipe",
    "name": "Tomato Soup",
    "recipeIngredient": ["1 kg tomatoes"],
    "recipeInstructions": [{"@type": "HowToStep", "text": "Simmer."}],
}


def run_worker(engine: Engine) -> None:
    """Let the background worker finish everything that is due (no thread, no sleeping)."""
    with Session(engine) as session:
        while process_pending_once(session):
            pass


def recipe_page(**overrides: Any) -> dict[str, Any]:
    """Build an upload whose snapshot contains a real schema.org Recipe."""
    snapshot = {**page()["snapshot"], "jsonLd": [RECIPE_LD]}
    return page(snapshot=snapshot, **overrides)


def test_upload_extracts_and_stores_the_recipe(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """A recipe page is "pending" after the upload and "ok" after the worker ran."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()

    assert created["extractionStatus"] == "pending"
    run_worker(engine)
    body = client.get(f"/api/items/{created['id']}/recipe", headers=anna).json()
    assert body["status"] == "ok"
    assert body["error"] is None
    assert body["recipe"]["name"] == "Tomato Soup"
    assert body["recipe"]["steps"] == [{"text": "Simmer.", "section": None}]
    with Session(engine) as session:
        stored = session.exec(select(SavedItem)).one()
    assert stored.extraction_data is not None
    assert stored.extraction_data["name"] == "Tomato Soup"


def test_failed_extraction_is_stored_not_raised(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """The default test page has no usable Recipe: the upload succeeds, the item fails later."""
    response = client.post("/api/items", json=page(), headers=anna)
    run_worker(engine)

    assert response.status_code == 201
    body = client.get(f"/api/items/{response.json()['id']}/recipe", headers=anna).json()
    assert body["status"] == "failed"
    assert body["recipe"] is None
    assert body["error"]


def test_other_categories_are_not_applicable(client: TestClient, anna: Headers) -> None:
    """Categories without a plugin are marked and not treated as errors."""
    created = client.post("/api/items", json=recipe_page(category="diy"), headers=anna).json()

    body = client.get(f"/api/items/{created['id']}/recipe", headers=anna).json()
    assert body == {"status": "not_applicable", "recipe": None, "error": None}


def test_newer_upload_runs_extraction_again(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """A failed item is queued again by a newer version and becomes "ok" with a real recipe."""
    first = client.post("/api/items", json=page(), headers=anna).json()
    run_worker(engine)
    assert client.get(f"/api/items/{first['id']}/recipe", headers=anna).json()["status"] == "failed"

    second = client.post(
        "/api/items", json=recipe_page(updatedAt="2026-11-02T10:00:00Z"), headers=anna
    ).json()
    assert second["extractionStatus"] == "pending"
    run_worker(engine)

    body = client.get(f"/api/items/{first['id']}/recipe", headers=anna).json()
    assert body["recipe"]["name"] == "Tomato Soup"
    assert body["error"] is None


def test_older_upload_keeps_the_existing_extraction(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """An ignored stale upload must not overwrite the stored result."""
    client.post("/api/items", json=recipe_page(updatedAt="2026-11-05T10:00:00Z"), headers=anna)
    run_worker(engine)

    stale = client.post("/api/items", json=page(updatedAt="2026-11-03T10:00:00Z"), headers=anna)

    assert stale.json()["extractionStatus"] == "ok"


def test_recipe_of_another_user_is_not_found(
    client: TestClient, anna: Headers, ben: Headers
) -> None:
    """Ben gets the same 404 for Anna's item as for an item that does not exist."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()

    assert client.get(f"/api/items/{created['id']}/recipe", headers=ben).status_code == 404
    assert client.get("/api/items/nonexistent/recipe", headers=anna).status_code == 404


def test_outdated_stored_recipe_is_reported_as_failed(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """Stored data that no longer fits the Recipe model gives "failed", not a 500."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()
    with Session(engine) as session:
        stored = session.exec(select(SavedItem)).one()
        stored.extraction_data = {"unexpected": "shape"}
        session.add(stored)
        session.commit()

    body = client.get(f"/api/items/{created['id']}/recipe", headers=anna).json()

    assert body["status"] == "failed"
    assert body["recipe"] is None


def test_recipe_endpoint_requires_login(client: TestClient, anna: Headers) -> None:
    """The recipe endpoint is protected like the other item endpoints."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()

    assert client.get(f"/api/items/{created['id']}/recipe").status_code == 401


def test_non_ascii_values_found_exactly_as_offered(client: TestClient, anna: Headers) -> None:
    """A tag or title with a capital umlaut, as offered by the facets, finds itself."""
    upload(client, anna, "Ärger Soße", tags=["Äpfel"])
    assert client.get("/api/items/facets", headers=anna).json()["tags"] == ["Äpfel"]
    assert titles(client, anna, tag="Äpfel") == ["Ärger Soße"]
    assert titles(client, anna, q="Ärger") == ["Ärger Soße"]


# --------------------------------------------------------------------------- #
# Exports
# --------------------------------------------------------------------------- #


def test_mealie_export_downloads_schema_org_json(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """The download is an attachment and carries the recipe's schema.org fields."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()
    run_worker(engine)

    response = client.get(f"/api/items/{created['id']}/export/mealie", headers=anna)

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    assert response.headers["content-disposition"] == (
        'attachment; filename="tomato-soup.mealie.json"'
    )
    body = response.json()
    assert body["@type"] == "Recipe"
    assert body["name"] == "Tomato Soup"
    assert body["recipeIngredient"] == ["1 kg tomatoes"]
    assert body["recipeInstructions"] == [{"@type": "HowToStep", "text": "Simmer."}]
    # The source page and the item's tags survive the export.
    assert body["url"] == "https://example.com/soup"
    assert body["keywords"] == "quick"


def test_csv_export_downloads_one_row(client: TestClient, anna: Headers, engine: Engine) -> None:
    """The CSV download is an attachment with a header row and one data row."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()
    run_worker(engine)

    response = client.get(f"/api/items/{created['id']}/export/csv", headers=anna)

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["content-disposition"] == 'attachment; filename="tomato-soup.csv"'
    lines = response.text.splitlines()
    assert lines[0].startswith("name,description,")
    assert len(lines) == 2
    assert lines[1].startswith("Tomato Soup,")


def test_export_without_a_recipe_is_a_conflict(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """An item without a successful extraction explains why it cannot be exported."""
    created = client.post("/api/items", json=page(), headers=anna).json()
    run_worker(engine)

    for path in ("export/mealie", "export/csv"):
        response = client.get(f"/api/items/{created['id']}/{path}", headers=anna)
        assert response.status_code == 409
        assert "no extracted recipe" in response.json()["detail"]

    push = client.post(f"/api/items/{created['id']}/export/mealie", headers=anna)
    assert push.status_code == 409


def test_exports_of_another_user_are_not_found(
    client: TestClient, anna: Headers, ben: Headers
) -> None:
    """Ben gets a 404 for Anna's item on every export path."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()

    assert client.get(f"/api/items/{created['id']}/export/mealie", headers=ben).status_code == 404
    assert client.get(f"/api/items/{created['id']}/export/csv", headers=ben).status_code == 404
    assert client.post(f"/api/items/{created['id']}/export/mealie", headers=ben).status_code == 404


@pytest.mark.parametrize(
    ("method", "path"),
    [("get", "export/mealie"), ("get", "export/csv"), ("post", "export/mealie")],
)
def test_export_endpoints_require_login(
    client: TestClient, anna: Headers, method: str, path: str
) -> None:
    """Downloads and the push are protected like the other item endpoints."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()

    response = getattr(client, method)(f"/api/items/{created['id']}/{path}")
    assert response.status_code == 401


def test_push_without_mealie_configuration_is_unavailable(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """An unconfigured server answers 503 instead of trying to reach Mealie."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()
    run_worker(engine)

    response = client.post(f"/api/items/{created['id']}/export/mealie", headers=anna)

    assert response.status_code == 503
    assert "not configured" in response.json()["detail"]


def test_push_returns_mealies_slug(
    client: TestClient,
    anna: Headers,
    engine: Engine,
    use_settings: Callable[..., None],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A configured server forwards the export and reports the created slug."""
    use_settings(mealie_url="https://mealie.example.org", mealie_token="secret")
    sent: dict[str, Any] = {}

    def fake_push(settings, recipe, *, source_url=None, transport=None):
        sent["settings"] = settings
        sent["recipe"] = recipe
        sent["source_url"] = source_url
        return "tomato-soup"

    monkeypatch.setattr(items_module, "push_recipe", fake_push)
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()
    run_worker(engine)

    response = client.post(f"/api/items/{created['id']}/export/mealie", headers=anna)

    assert response.status_code == 200
    assert response.json() == {"slug": "tomato-soup"}
    assert sent["recipe"]["name"] == "Tomato Soup"
    assert sent["source_url"] == "https://example.com/soup"


def test_push_reports_a_mealie_failure_as_bad_gateway(
    client: TestClient,
    anna: Headers,
    engine: Engine,
    use_settings: Callable[..., None],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A refusal from Mealie becomes a 502 with its safe message."""
    use_settings(mealie_url="https://mealie.example.org", mealie_token="secret")

    def failing_push(*_args, **_kwargs):
        raise items_module.MealieError("Mealie could not be reached.")

    monkeypatch.setattr(items_module, "push_recipe", failing_push)
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()
    run_worker(engine)

    response = client.post(f"/api/items/{created['id']}/export/mealie", headers=anna)

    assert response.status_code == 502
    assert response.json()["detail"] == "Mealie could not be reached."


def test_export_of_an_outdated_stored_recipe_is_a_conflict(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """A stored recipe that no longer fits the model is not exported as garbage."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()
    run_worker(engine)
    with Session(engine) as session:
        stored = session.exec(select(SavedItem)).one()
        stored.extraction_data = {"unexpected": "shape"}
        session.add(stored)
        session.commit()

    response = client.get(f"/api/items/{created['id']}/export/mealie", headers=anna)

    assert response.status_code == 409
    assert "outdated" in response.json()["detail"]


def test_export_accepts_a_user_edited_recipe(client: TestClient, anna: Headers) -> None:
    """A recipe the user edited has status "done" and must be exportable like an "ok" one."""
    created = client.post("/api/items", json=recipe_page(), headers=anna).json()
    edited = {"name": "My Soup", "ingredients": ["2 onions"], "steps": [{"text": "Boil."}]}
    put = client.put(f"/api/items/{created['id']}/recipe", json=edited, headers=anna)
    assert put.json()["status"] == "done"

    mealie = client.get(f"/api/items/{created['id']}/export/mealie", headers=anna)
    csv = client.get(f"/api/items/{created['id']}/export/csv", headers=anna)

    assert mealie.status_code == 200
    assert mealie.json()["name"] == "My Soup"
    assert csv.status_code == 200
    assert csv.text.splitlines()[1].startswith("My Soup,")


def test_export_of_an_unknown_item_is_not_found(client: TestClient, anna: Headers) -> None:
    """A missing ID gets the same 404 as another user's item on every export path."""
    assert client.get("/api/items/unknown/export/mealie", headers=anna).status_code == 404
    assert client.get("/api/items/unknown/export/csv", headers=anna).status_code == 404
    assert client.post("/api/items/unknown/export/mealie", headers=anna).status_code == 404


# --- Deleting an item (#19) ---------------------------------------------------------------


def _item_id(client: TestClient, headers: Headers, name: str) -> str:
    """Upload a page and return the server ID of the item."""
    body = page(url=f"https://example.com/{name}", title=name)
    return str(client.post("/api/items", json=body, headers=headers).json()["id"])


def test_delete_removes_own_item(client: TestClient, anna: Headers) -> None:
    """DELETE answers 204 without a body and the item disappears from the list."""
    item_id = _item_id(client, anna, "soup")
    response = client.delete(f"/api/items/{item_id}", headers=anna)
    assert response.status_code == 204
    assert response.content == b""
    assert titles(client, anna) == []
    assert client.get(f"/api/items/{item_id}/recipe", headers=anna).status_code == 404


def test_delete_keeps_the_other_items(client: TestClient, anna: Headers) -> None:
    """Only the named item is removed."""
    first = _item_id(client, anna, "one")
    _item_id(client, anna, "two")
    assert client.delete(f"/api/items/{first}", headers=anna).status_code == 204
    assert titles(client, anna) == ["two"]


def test_delete_of_a_foreign_item_is_404_and_changes_nothing(
    client: TestClient, anna: Headers, ben: Headers
) -> None:
    """Ben cannot delete (or probe) Anna's item: the same 404 as for an unknown ID."""
    item_id = _item_id(client, anna, "soup")
    assert client.delete(f"/api/items/{item_id}", headers=ben).status_code == 404
    assert titles(client, anna) == ["soup"]


def test_delete_of_an_unknown_id_is_404(client: TestClient, anna: Headers) -> None:
    """An ID that never existed gives 404."""
    assert client.delete("/api/items/nope", headers=anna).status_code == 404


def test_delete_twice_gives_404_the_second_time(client: TestClient, anna: Headers) -> None:
    """The second delete finds nothing; the extension treats that as "already gone"."""
    item_id = _item_id(client, anna, "soup")
    assert client.delete(f"/api/items/{item_id}", headers=anna).status_code == 204
    assert client.delete(f"/api/items/{item_id}", headers=anna).status_code == 404


def test_delete_wins_over_server_side_edits(client: TestClient, anna: Headers) -> None:
    """An item edited in the web app (tags, note, status "done") is deleted anyway."""
    item_id = _item_id(client, anna, "soup")
    edit = client.patch(f"/api/items/{item_id}", json={"note": "edited"}, headers=anna)
    assert edit.status_code == 200
    assert client.delete(f"/api/items/{item_id}", headers=anna).status_code == 204
    assert titles(client, anna) == []


def test_delete_requires_login(client: TestClient) -> None:
    """No token, no delete."""
    assert client.delete("/api/items/x").status_code == 401


def test_item_can_be_uploaded_again_after_delete(client: TestClient, anna: Headers) -> None:
    """A page re-saved after the deletion becomes a new item with a new ID."""
    old = _item_id(client, anna, "soup")
    client.delete(f"/api/items/{old}", headers=anna)
    assert _item_id(client, anna, "soup") != old
    assert titles(client, anna) == ["soup"]
