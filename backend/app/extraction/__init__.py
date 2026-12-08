"""
Extraction package: turns a saved page into structured data.

There is one *plugin* per project type (recipes today; DIY projects and lyrics
later). Each plugin follows the same contract (see `base.py`):

1. Try cheap, deterministic extraction first (schema.org JSON-LD today; later
   `recipe-scrapers` and HTML parsing).
2. Only if that fails, and an LLM provider is configured (see `app.llm`), ask it
   for structured data (`LLM_EXTRACTORS`). Off by default.
3. Validate the result against a Pydantic model before it is stored.

`run_extraction()` is the one entry point for the extraction itself. The background
worker (`worker.py`) calls it, not the upload: an LLM call can take a minute, and the
upload must not wait for it (`initial_status()` tells the upload what to store). It
looks up the plugin of a category in the `PLUGINS` registry and never raises: every
problem becomes a stored "failed" result, so a broken page can never make an upload fail.
"""

import logging
from collections.abc import Callable
from typing import Any

from pydantic import BaseModel

from app.extraction.base import (
    STATUS_FAILED,
    STATUS_NOT_APPLICABLE,
    STATUS_OK,
    STATUS_PENDING,
    ExtractionError,
    ExtractionOutcome,
    ExtractionPlugin,
    RetryableExtractionError,
)
from app.extraction.llm_recipe import extract_recipe_with_llm
from app.extraction.recipe import RecipePlugin
from app.llm import get_llm_provider
from app.llm.base import LLMProvider

logger = logging.getLogger(__name__)

# The registry: category ID -> the plugin that handles it. Adding a project type
# means writing one plugin class and adding one line here. A plain dict is enough;
# no framework or auto-discovery is needed for a handful of plugins.
PLUGINS: dict[str, ExtractionPlugin] = {
    "recipes": RecipePlugin(),
}

# The LLM fallback per category: category ID -> function(snapshot, provider) that
# returns a validated model or raises ExtractionError. Only recipes have one.
LLM_EXTRACTORS: dict[str, Callable[[dict[str, Any], LLMProvider], BaseModel]] = {
    "recipes": extract_recipe_with_llm,
}


def initial_status(category: str) -> str:
    """
    Return the status a freshly uploaded (or re-queued) item of this category gets.

    "pending" if a plugin exists (the worker will extract it), otherwise
    "not_applicable" at once: there is nothing to wait for.
    """
    return STATUS_PENDING if category in PLUGINS else STATUS_NOT_APPLICABLE


def run_extraction(
    category: str, snapshot: dict[str, Any], llm: LLMProvider | None = None
) -> ExtractionOutcome:
    """
    Extract structured data from a page snapshot with the plugin of its category.

    Args:
        category: the item's category ID, e.g. "recipes" or "custom:1234".
        snapshot: the stored snapshot, in the shape of `PageSnapshot` (camelCase).
        llm: provider for the fallback; None means "use the one from the settings"
            (which is None unless configured). Tests pass a fake here.

    Returns:
        "not_applicable" if no plugin handles the category, "ok" with the data if
        the plugin succeeded, otherwise "failed" with a short message. Never raises.
    """
    plugin = PLUGINS.get(category)
    if plugin is None:
        return ExtractionOutcome(status=STATUS_NOT_APPLICABLE)
    try:
        return ExtractionOutcome(status=STATUS_OK, data=plugin.extract(snapshot))
    except ExtractionError as error:
        # The expected failure: the page simply has no usable data. Try the LLM.
        return _llm_fallback(category, snapshot, llm, str(error))
    except Exception:
        # The unexpected failure (a bug in a plugin): log the traceback for us,
        # tell the client little. A broad catch is the point here.
        logger.exception("Extraction plugin for %s crashed", category)
        return ExtractionOutcome(status=STATUS_FAILED, error="Unexpected extraction error.")


def _llm_fallback(
    category: str, snapshot: dict[str, Any], llm: LLMProvider | None, script_error: str
) -> ExtractionOutcome:
    """
    Second chance after the script-based plugin failed.

    Returns the script failure unchanged if there is no provider or no fallback for
    the category; otherwise the LLM result ("ok", or "failed" naming both reasons).
    """
    extractor = LLM_EXTRACTORS.get(category)
    if extractor is None:
        return ExtractionOutcome(status=STATUS_FAILED, error=script_error)
    provider = llm or get_llm_provider()
    if provider is None:
        return ExtractionOutcome(status=STATUS_FAILED, error=script_error)
    try:
        return ExtractionOutcome(status=STATUS_OK, data=extractor(snapshot, provider))
    except RetryableExtractionError as error:
        # Same "failed" result, but flagged so the worker may try again.
        return ExtractionOutcome(
            status=STATUS_FAILED, error=f"{script_error} {error}", retryable=True
        )
    except ExtractionError as error:
        return ExtractionOutcome(status=STATUS_FAILED, error=f"{script_error} {error}")
    except Exception:
        logger.exception("LLM extraction for %s crashed", category)
        return ExtractionOutcome(
            status=STATUS_FAILED, error=f"{script_error} The LLM fallback failed unexpectedly."
        )
