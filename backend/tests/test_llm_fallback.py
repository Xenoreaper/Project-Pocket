"""Tests for the LLM extraction fallback. A fake provider is used; no network anywhere."""

import json
import urllib.request
from typing import Any

import pytest
from pydantic import ValidationError

from app.config import Settings
from app.extraction import run_extraction
from app.extraction.llm_recipe import MAX_TEXT_CHARS
from app.llm import get_llm_provider
from app.llm.openai_compatible import LLMError, OpenAICompatibleProvider

GOOD_ANSWER = json.dumps(
    {
        "name": "Pancakes",
        "recipeIngredient": ["200 g flour", "2 eggs"],
        "recipeInstructions": ["Mix.", "Fry."],
        "prepTime": "PT10M",
    }
)


class FakeProvider:
    """Returns a canned answer (or raises) and remembers the prompts it got."""

    name = "fake"

    def __init__(self, answer: str | Exception = GOOD_ANSWER) -> None:
        self.answer = answer
        self.prompts: list[str] = []

    def complete(self, prompt: str) -> str:
        """Record the prompt, then answer or raise like a real provider."""
        self.prompts.append(prompt)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def page(
    text: str = "Pancakes: mix flour and eggs, fry.", json_ld: list[Any] | None = None
) -> dict[str, Any]:
    """A snapshot without a usable Recipe unless `json_ld` provides one."""
    return {"jsonLd": json_ld or [], "text": text, "capturedAt": "2026-11-01T10:00:00Z"}


def test_valid_answer_is_stored_and_marked_as_llm() -> None:
    """No JSON-LD + provider -> ok, validated through the same Recipe model."""
    outcome = run_extraction("recipes", page(), llm=FakeProvider())

    assert outcome.status == "ok"
    assert outcome.data is not None
    assert outcome.data.source == "llm"  # type: ignore[attr-defined]
    assert outcome.data.name == "Pancakes"  # type: ignore[attr-defined]
    assert outcome.data.prep_time == "PT10M"  # type: ignore[attr-defined]


def test_markdown_fenced_answer_with_chatter_is_accepted() -> None:
    """Models like to wrap JSON in a fence and add a sentence; both are stripped."""
    answer = f"Sure! Here you go:\n```json\n{GOOD_ANSWER}\n```"

    outcome = run_extraction("recipes", page(), llm=FakeProvider(answer))

    assert outcome.status == "ok"


@pytest.mark.parametrize(
    "answer",
    [
        pytest.param("I could not find a recipe.", id="prose"),
        pytest.param("{not json}", id="broken-json"),
        pytest.param('["a", "b"]', id="json-but-no-object"),
        pytest.param('{"error": "no recipe"}', id="model-says-no-recipe"),
        pytest.param('{"name": "Empty"}', id="no-content"),
        pytest.param('{"recipeIngredient": ["x"]}', id="no-name"),
        pytest.param('{"name": "X", "recipeIngredient": [{"a": 1}]}', id="garbage-fields"),
    ],
)
def test_invalid_answer_is_failed_never_a_recipe(answer: str) -> None:
    """Whatever the model says, only a valid recipe becomes data."""
    outcome = run_extraction("recipes", page(), llm=FakeProvider(answer))

    assert outcome.status == "failed"
    assert outcome.data is None
    # The reason of the script failure and of the LLM failure are both named.
    assert outcome.error is not None and "No schema.org Recipe" in outcome.error


def test_provider_error_is_failed_without_crash() -> None:
    """A network error becomes a failed result with a generic message."""
    outcome = run_extraction("recipes", page(), llm=FakeProvider(LLMError("boom")))

    assert outcome.status == "failed"
    assert outcome.error is not None and "LLM request failed" in outcome.error
    assert "boom" not in outcome.error  # internals stay in the log


def test_page_without_text_does_not_call_the_llm() -> None:
    """Nothing to read -> no request (and no data sent)."""
    provider = FakeProvider()

    outcome = run_extraction("recipes", page(text="   "), llm=provider)

    assert outcome.status == "failed"
    assert provider.prompts == []


def test_long_text_is_truncated() -> None:
    """Only the first MAX_TEXT_CHARS characters go to the model."""
    provider = FakeProvider()

    # "§" does not occur in the prompt wording, so it can be counted exactly.
    run_extraction("recipes", page(text="§" * (MAX_TEXT_CHARS * 3)), llm=provider)

    assert provider.prompts[0].count("§") == MAX_TEXT_CHARS


def test_script_extraction_wins_and_llm_is_not_called() -> None:
    """With working JSON-LD the LLM is never asked (cheap first, AGENTS.md section 6)."""
    node = {"@type": "Recipe", "name": "Toast", "recipeIngredient": ["bread"]}
    provider = FakeProvider()

    outcome = run_extraction("recipes", page(json_ld=[node]), llm=provider)

    assert outcome.status == "ok"
    assert outcome.data.source == "script"  # type: ignore[union-attr]
    assert provider.prompts == []


def test_other_categories_never_use_the_llm() -> None:
    """The fallback exists for recipes only; other categories stay not_applicable."""
    provider = FakeProvider()

    assert run_extraction("diy", page(), llm=provider).status == "not_applicable"
    assert provider.prompts == []


def test_off_by_default() -> None:
    """Without settings there is no provider and a recipe-less page just fails."""
    assert get_llm_provider() is None
    outcome = run_extraction("recipes", page())

    assert outcome.status == "failed"
    assert outcome.error == "No schema.org Recipe found in the page data."


def test_settings_build_the_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    """The settings choose and configure the provider (the key stays in memory only)."""
    from app.config import get_settings

    monkeypatch.setenv("POCKET_LLM_PROVIDER", "openai-compatible")
    monkeypatch.setenv("POCKET_LLM_BASE_URL", "http://localhost:11434/v1/")
    monkeypatch.setenv("POCKET_LLM_MODEL", "llama3.1")
    get_settings.cache_clear()
    try:
        provider = get_llm_provider()
    finally:
        get_settings.cache_clear()

    assert isinstance(provider, OpenAICompatibleProvider)
    assert provider.timeout == 60  # the default of POCKET_LLM_TIMEOUT_SECONDS
    assert provider.url == "http://localhost:11434/v1/chat/completions"


@pytest.mark.parametrize(
    "values",
    [
        pytest.param({"llm_provider": "openai-compatible"}, id="no-url-no-model"),
        pytest.param(
            {"llm_provider": "openai-compatible", "llm_base_url": "http://h/v1"}, id="no-model"
        ),
        pytest.param(
            {"llm_provider": "openai-compatible", "llm_base_url": "file:///x", "llm_model": "m"},
            id="not-http",
        ),
        pytest.param({"llm_provider": "gemini"}, id="unknown-provider"),
        pytest.param({"llm_timeout_seconds": 0}, id="zero-timeout"),
    ],
)
def test_invalid_llm_settings_are_refused(values: dict[str, Any]) -> None:
    """Misconfiguration stops the app at startup instead of failing silently later."""
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **values)  # type: ignore[call-arg]


def test_valid_llm_settings_are_accepted() -> None:
    """A complete setup passes; the API key is optional (Ollama needs none)."""
    settings = Settings(
        _env_file=None,  # type: ignore[call-arg]
        llm_provider="openai-compatible",
        llm_base_url="https://llm.example.org/v1",
        llm_model="m",
    )

    assert settings.llm_api_key == ""


class FakeResponse:
    """Stands in for the object `urlopen` returns (a context manager with `read`)."""

    def __init__(self, body: bytes) -> None:
        self.body = body

    def __enter__(self) -> "FakeResponse":
        return self

    def __exit__(self, *args: object) -> None:
        return None

    def read(self) -> bytes:
        """Return the canned HTTP body."""
        return self.body


def test_provider_sends_openai_request_and_reads_reply(monkeypatch: pytest.MonkeyPatch) -> None:
    """URL, bearer header, JSON body and reply parsing of the HTTP provider."""
    seen: dict[str, Any] = {}

    def fake_urlopen(request: urllib.request.Request, timeout: float) -> FakeResponse:
        seen["url"] = request.full_url
        seen["auth"] = request.get_header("Authorization")
        seen["body"] = json.loads(request.data)  # type: ignore[arg-type]
        seen["timeout"] = timeout
        reply = {"choices": [{"message": {"content": "hello"}}]}
        return FakeResponse(json.dumps(reply).encode())

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    provider = OpenAICompatibleProvider("https://h.example.org/v1/", "m", "secret-key", timeout=5)

    assert provider.complete("hi") == "hello"
    assert seen["url"] == "https://h.example.org/v1/chat/completions"
    assert seen["auth"] == "Bearer secret-key"
    assert seen["body"]["messages"] == [{"role": "user", "content": "hi"}]
    assert seen["timeout"] == 5


@pytest.mark.parametrize("body", [b"not json", b'{"choices": []}', b'{"choices":[{"message":{}}]}'])
def test_provider_rejects_unexpected_replies(monkeypatch: pytest.MonkeyPatch, body: bytes) -> None:
    """Bad JSON or a missing answer raise LLMError, and the key is not in the message."""
    monkeypatch.setattr(urllib.request, "urlopen", lambda request, timeout: FakeResponse(body))
    provider = OpenAICompatibleProvider("https://h.example.org/v1", "m", "secret-key")

    with pytest.raises(LLMError) as info:
        provider.complete("hi")
    assert "secret-key" not in str(info.value)


def test_provider_wraps_network_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    """A timeout or refused connection becomes LLMError."""

    def broken(request: urllib.request.Request, timeout: float) -> FakeResponse:
        raise TimeoutError("slow")

    monkeypatch.setattr(urllib.request, "urlopen", broken)

    with pytest.raises(LLMError):
        OpenAICompatibleProvider("https://h.example.org/v1", "m").complete("hi")
