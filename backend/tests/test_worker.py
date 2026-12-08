"""
Tests for background extraction: the queue, the worker, retries, backfill and the
"extract again" endpoint.

No network and no sleeping: a fake LLM provider replaces the real one, and the tests
call `process_pending_once` directly (the worker loop is only a thin wrapper around
it) with a fixed `now` to step through the retry delays.
"""

import json
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session, create_engine, select

from app import main as main_module
from app.config import Settings, get_settings
from app.extraction.worker import (
    MAX_ATTEMPTS,
    ExtractionWorker,
    process_pending_once,
    queue_unextracted,
)
from app.llm.openai_compatible import LLMError
from app.models import SavedItem

Headers = dict[str, str]

GOOD_ANSWER = json.dumps(
    {"name": "Pancakes", "recipeIngredient": ["flour"], "recipeInstructions": ["Fry."]}
)
NOW = datetime(2026, 12, 8, 12, 0, 0)  # naive UTC, like the stored timestamps


class FakeProvider:
    """A fake LLM provider: answers or raises, counts calls, can run a hook mid-call."""

    name = "fake"

    def __init__(
        self, answer: str | Exception = GOOD_ANSWER, during_call: Callable[[], None] | None = None
    ) -> None:
        self.answer = answer
        self.during_call = during_call
        self.calls = 0

    def complete(self, prompt: str) -> str:
        """Count the call, run the hook, then answer or raise like a real provider."""
        self.calls += 1
        if self.during_call is not None:
            self.during_call()
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def upload_body(**overrides: Any) -> dict[str, Any]:
    """An upload whose snapshot has no JSON-LD, only text (so the LLM fallback is needed)."""
    body: dict[str, Any] = {
        "url": "https://example.com/pancakes",
        "title": "Pancakes",
        "category": "recipes",
        "categoryLabel": "Recipes",
        "tags": [],
        "note": "",
        "snapshot": {
            "jsonLd": [],
            "text": "Pancakes: mix flour and eggs, fry.",
            "capturedAt": "2026-11-01T10:00:00.000Z",
            "truncated": False,
        },
        "savedAt": "2026-11-01T10:00:00.000Z",
        "updatedAt": "2026-11-01T10:00:00.000Z",
    }
    body.update(overrides)
    return body


def recipe_body(**overrides: Any) -> dict[str, Any]:
    """An upload with real schema.org JSON-LD, which needs no LLM."""
    node = {"@type": "Recipe", "name": "Toast", "recipeIngredient": ["bread"]}
    body = upload_body(**overrides)
    body["snapshot"] = {**body["snapshot"], "jsonLd": [node]}
    return body


@pytest.fixture
def anna(register_and_login: Callable[[str], Headers]) -> Headers:
    """Auth header of a registered user."""
    return register_and_login("anna")


@pytest.fixture
def ben(register_and_login: Callable[[str], Headers]) -> Headers:
    """Auth header of a second user."""
    return register_and_login("ben")


def stored(engine: Engine) -> SavedItem:
    """Read the only item from the database, as the worker sees it."""
    with Session(engine) as session:
        return session.exec(select(SavedItem)).one()


def work(engine: Engine, llm: FakeProvider | None = None, now: datetime = NOW) -> bool:
    """Run one worker round and return whether an item was processed."""
    with Session(engine) as session:
        return process_pending_once(session, llm, now)


# --- Upload only queues ------------------------------------------------------------


def test_upload_answers_pending_and_does_not_call_the_llm(
    client: TestClient, anna: Headers, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The upload stores the page as "pending" and never touches the LLM provider."""
    provider = FakeProvider()
    # If the upload still extracted, it would ask for this provider.
    monkeypatch.setattr("app.extraction.get_llm_provider", lambda: provider)

    response = client.post("/api/items", json=upload_body(), headers=anna)

    assert response.status_code == 201
    assert response.json()["extractionStatus"] == "pending"
    assert provider.calls == 0
    item = stored(engine)
    assert item.extraction_status == "pending"
    assert item.extraction_data is None


def test_category_without_plugin_is_not_applicable_at_once(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """Nothing to wait for: the worker never needs to look at a DIY page."""
    response = client.post("/api/items", json=upload_body(category="diy"), headers=anna)

    assert response.json()["extractionStatus"] == "not_applicable"
    assert work(engine) is False


# --- The worker --------------------------------------------------------------------


def test_worker_with_nothing_pending_does_nothing(engine: Engine) -> None:
    """An empty queue returns False, so the loop knows to sleep."""
    assert work(engine) is False


def test_worker_extracts_script_data(client: TestClient, anna: Headers, engine: Engine) -> None:
    """A page with JSON-LD becomes "ok" with data and no LLM call."""
    client.post("/api/items", json=recipe_body(), headers=anna)
    provider = FakeProvider()

    assert work(engine, provider) is True

    item = stored(engine)
    assert item.extraction_status == "ok"
    assert item.extraction_data is not None and item.extraction_data["name"] == "Toast"
    assert provider.calls == 0
    assert work(engine, provider) is False  # nothing left


def test_worker_uses_the_llm_fallback(client: TestClient, anna: Headers, engine: Engine) -> None:
    """Without JSON-LD the fake provider's answer becomes the recipe."""
    client.post("/api/items", json=upload_body(), headers=anna)

    work(engine, FakeProvider())

    item = stored(engine)
    assert item.extraction_status == "ok"
    assert item.extraction_data is not None and item.extraction_data["source"] == "llm"


def test_worker_marks_a_page_without_recipe_as_failed(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """With no provider configured a recipe-less page ends as "failed"."""
    client.post("/api/items", json=upload_body(), headers=anna)

    work(engine)  # llm=None and none configured -> script result only

    item = stored(engine)
    assert item.extraction_status == "failed"
    assert item.extraction_error


def test_worker_handles_the_oldest_item_first(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """One item per round, in upload order."""
    client.post("/api/items", json=recipe_body(url="https://example.com/1"), headers=anna)
    client.post("/api/items", json=recipe_body(url="https://example.com/2"), headers=anna)

    work(engine)

    with Session(engine) as session:
        by_url = {item.url: item.extraction_status for item in session.exec(select(SavedItem))}
    assert by_url == {"https://example.com/1": "ok", "https://example.com/2": "pending"}


# --- Retries -----------------------------------------------------------------------


def test_failed_llm_request_is_retried_with_growing_delay_then_fails(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """Three attempts in total; the waiting time doubles; then the item is "failed"."""
    client.post("/api/items", json=upload_body(), headers=anna)
    provider = FakeProvider(LLMError("timeout"))
    base = get_settings().extraction_retry_base_seconds

    # Attempt 1 fails: still pending, next try after `base` seconds.
    assert work(engine, provider, NOW) is True
    item = stored(engine)
    assert (item.extraction_status, item.extraction_attempts) == ("pending", 1)
    assert item.extraction_next_attempt_at == NOW + timedelta(seconds=base)

    # Not due yet: the worker leaves it alone.
    assert work(engine, provider, NOW + timedelta(seconds=base - 1)) is False
    assert provider.calls == 1

    # Attempt 2 fails: the delay doubled.
    later = NOW + timedelta(seconds=base)
    assert work(engine, provider, later) is True
    item = stored(engine)
    assert (item.extraction_status, item.extraction_attempts) == ("pending", 2)
    assert item.extraction_next_attempt_at == later + timedelta(seconds=2 * base)

    # Attempt 3 (the last) fails: final.
    last = later + timedelta(seconds=2 * base)
    assert work(engine, provider, last) is True
    item = stored(engine)
    assert MAX_ATTEMPTS == 3 and provider.calls == 3
    assert item.extraction_status == "failed"
    assert item.extraction_error is not None and "LLM request failed" in item.extraction_error
    assert item.extraction_next_attempt_at is None
    assert work(engine, provider, last + timedelta(days=1)) is False


def test_retry_can_succeed(client: TestClient, anna: Headers, engine: Engine) -> None:
    """A provider that recovers after a failure gives "ok" and clears the bookkeeping."""
    client.post("/api/items", json=upload_body(), headers=anna)
    work(engine, FakeProvider(LLMError("timeout")), NOW)

    later = NOW + timedelta(hours=1)
    work(engine, FakeProvider(), later)

    item = stored(engine)
    assert item.extraction_status == "ok"
    assert item.extraction_attempts is None
    assert item.extraction_next_attempt_at is None


@pytest.mark.parametrize(
    "answer",
    [
        pytest.param('{"error": "no recipe"}', id="model-says-no-recipe"),
        pytest.param("this is not json", id="invalid-answer"),
    ],
)
def test_no_recipe_and_invalid_answers_are_final(
    client: TestClient, anna: Headers, engine: Engine, answer: str
) -> None:
    """Asking again would give the same answer, so there is exactly one attempt."""
    client.post("/api/items", json=upload_body(), headers=anna)
    provider = FakeProvider(answer)

    work(engine, provider)

    item = stored(engine)
    assert item.extraction_status == "failed"
    assert item.extraction_attempts is None
    assert provider.calls == 1
    assert work(engine, provider, NOW + timedelta(days=1)) is False


# --- Backfill ----------------------------------------------------------------------


def test_backfill_queues_items_that_were_never_extracted(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """Rows with status NULL (synced before extraction existed) get queued, once."""
    client.post("/api/items", json=upload_body(url="https://example.com/a"), headers=anna)
    diy = upload_body(url="https://example.com/b", category="diy")
    client.post("/api/items", json=diy, headers=anna)
    with Session(engine) as session:
        for item in session.exec(select(SavedItem)).all():
            item.extraction_status = None  # like a row from before migration 0003
            session.add(item)
        session.commit()

    with Session(engine) as session:
        assert queue_unextracted(session) == 2
        assert queue_unextracted(session) == 0  # nothing left to queue

    with Session(engine) as session:
        by_category = {i.category: i.extraction_status for i in session.exec(select(SavedItem))}
    assert by_category == {"recipes": "pending", "diy": "not_applicable"}
    assert work(engine, FakeProvider()) is True  # and the worker now picks the recipe up


# --- Edit during extraction --------------------------------------------------------


def test_result_is_dropped_if_the_item_was_edited_meanwhile(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """A newer upload during the LLM call wins: the old result must not overwrite it."""
    client.post("/api/items", json=upload_body(), headers=anna)

    def edit_while_extracting() -> None:
        """Simulate the user syncing a newer version while the LLM is thinking."""
        newer = recipe_body(title="Better title", updatedAt="2026-11-02T10:00:00Z")
        assert client.post("/api/items", json=newer, headers=anna).status_code == 200

    assert work(engine, FakeProvider(during_call=edit_while_extracting)) is True

    item = stored(engine)
    assert item.title == "Better title"
    assert item.extraction_status == "pending"  # the stale result was not written
    assert item.extraction_data is None

    # The next round extracts the new version (script data, so no LLM is needed).
    assert work(engine) is True
    item = stored(engine)
    assert item.extraction_status == "ok"
    assert item.extraction_data is not None and item.extraction_data["name"] == "Toast"


# --- Restart -----------------------------------------------------------------------


def test_pending_items_survive_a_restart(client: TestClient, anna: Headers, engine: Engine) -> None:
    """The queue is the database: a new process (new engine) finds the same pending item."""
    client.post("/api/items", json=recipe_body(), headers=anna)
    engine.dispose()  # "the server stops"

    restarted = create_engine(
        engine.url, connect_args={"check_same_thread": False}
    )  # "the server starts again"
    try:
        assert work(restarted) is True
        assert stored(restarted).extraction_status == "ok"
    finally:
        restarted.dispose()


# --- The endpoint ------------------------------------------------------------------


def test_extract_again_queues_a_failed_item(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """POST /extract resets a failed item to "pending"; the worker then redoes it."""
    created = client.post("/api/items", json=upload_body(), headers=anna).json()
    work(engine)
    assert stored(engine).extraction_status == "failed"

    response = client.post(f"/api/items/{created['id']}/extract", headers=anna)

    assert response.status_code == 200
    assert response.json()["extractionStatus"] == "pending"
    item = stored(engine)
    assert item.extraction_error is None and item.extraction_attempts is None
    work(engine, FakeProvider())
    assert stored(engine).extraction_status == "ok"


def test_extract_again_of_another_users_item_is_404(
    client: TestClient, anna: Headers, ben: Headers, engine: Engine
) -> None:
    """Same answer as for a missing item, and the item stays untouched."""
    created = client.post("/api/items", json=recipe_body(), headers=anna).json()
    work(engine)

    assert client.post(f"/api/items/{created['id']}/extract", headers=ben).status_code == 404
    assert client.post("/api/items/nonexistent/extract", headers=ben).status_code == 404
    assert stored(engine).extraction_status == "ok"


def test_extract_again_requires_login(client: TestClient) -> None:
    """Like every item endpoint."""
    assert client.post("/api/items/anything/extract").status_code == 401


def test_extract_again_for_a_category_without_plugin(client: TestClient, anna: Headers) -> None:
    """There is nothing to queue, so the item stays "not_applicable"."""
    created = client.post("/api/items", json=upload_body(category="diy"), headers=anna).json()

    response = client.post(f"/api/items/{created['id']}/extract", headers=anna)

    assert response.json()["extractionStatus"] == "not_applicable"


# --- The thread and the app lifespan -----------------------------------------------


def test_worker_thread_processes_and_stops(
    client: TestClient, anna: Headers, engine: Engine
) -> None:
    """The real thread backfills, extracts a pending item and stops on request."""
    client.post("/api/items", json=recipe_body(), headers=anna)
    worker = ExtractionWorker(engine, poll_seconds=0.01)

    worker.start()
    try:
        # The only place with a (short, bounded) wait: the thread runs on its own.
        deadline = time.monotonic() + 5
        while stored(engine).extraction_status != "ok" and time.monotonic() < deadline:
            time.sleep(0.01)
    finally:
        worker.stop()

    assert stored(engine).extraction_status == "ok"
    assert not worker._thread.is_alive()


class RecordingWorker:
    """Stands in for `ExtractionWorker` and records start and stop."""

    started = 0
    stopped = 0

    def __init__(self, engine: Engine, poll_seconds: float) -> None:
        """Accept the same arguments as the real worker and ignore them."""
        self.poll_seconds = poll_seconds

    def start(self) -> None:
        """Count the start."""
        RecordingWorker.started += 1

    def stop(self) -> None:
        """Count the stop."""
        RecordingWorker.stopped += 1


def test_lifespan_starts_and_stops_the_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    """Entering the app starts the worker, leaving it stops the worker."""
    RecordingWorker.started = RecordingWorker.stopped = 0
    monkeypatch.setattr(main_module, "ExtractionWorker", RecordingWorker)
    monkeypatch.setattr(main_module, "get_settings", lambda: Settings(_env_file=None))

    with TestClient(main_module.create_app()):
        assert (RecordingWorker.started, RecordingWorker.stopped) == (1, 0)

    assert (RecordingWorker.started, RecordingWorker.stopped) == (1, 1)


def test_lifespan_respects_the_off_switch(monkeypatch: pytest.MonkeyPatch) -> None:
    """With POCKET_EXTRACTION_WORKER_ENABLED=false no worker is created."""
    RecordingWorker.started = RecordingWorker.stopped = 0
    monkeypatch.setattr(main_module, "ExtractionWorker", RecordingWorker)
    monkeypatch.setattr(
        main_module,
        "get_settings",
        lambda: Settings(_env_file=None, extraction_worker_enabled=False),
    )

    with TestClient(main_module.create_app()):
        pass

    assert RecordingWorker.started == 0


def test_worker_settings_have_sensible_defaults() -> None:
    """On by default, polling every few seconds, first retry after half a minute."""
    settings = Settings(_env_file=None)

    assert settings.extraction_worker_enabled is True
    assert settings.extraction_poll_seconds == 2
    assert settings.extraction_retry_base_seconds == 30
    with pytest.raises(ValueError):
        Settings(_env_file=None, extraction_poll_seconds=0)
