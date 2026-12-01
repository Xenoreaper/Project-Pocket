"""
Extraction package: turns a saved page into structured data.

There is one *plugin* per project type (recipes today; DIY projects and lyrics
later). Each plugin follows the same contract (see `base.py`):

1. Try cheap, deterministic extraction first (schema.org JSON-LD today; later
   `recipe-scrapers` and HTML parsing).
2. Only if that fails, ask an LLM provider (see `app.llm`) for structured data.
   This step does not exist yet.
3. Validate the result against a Pydantic model before it is stored.

`run_extraction()` is the one entry point the API uses. It looks up the plugin of
a category in the `PLUGINS` registry and never raises: every problem becomes a
stored "failed" result, so a broken page can never make an upload fail.
"""

import logging
from typing import Any

from app.extraction.base import (
    STATUS_FAILED,
    STATUS_NOT_APPLICABLE,
    STATUS_OK,
    ExtractionError,
    ExtractionOutcome,
    ExtractionPlugin,
)
from app.extraction.recipe import RecipePlugin

logger = logging.getLogger(__name__)

# The registry: category ID -> the plugin that handles it. Adding a project type
# means writing one plugin class and adding one line here. A plain dict is enough;
# no framework or auto-discovery is needed for a handful of plugins.
PLUGINS: dict[str, ExtractionPlugin] = {
    "recipes": RecipePlugin(),
}


def run_extraction(category: str, snapshot: dict[str, Any]) -> ExtractionOutcome:
    """
    Extract structured data from a page snapshot with the plugin of its category.

    Args:
        category: the item's category ID, e.g. "recipes" or "custom:1234".
        snapshot: the stored snapshot, in the shape of `PageSnapshot` (camelCase).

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
        # The expected failure: the page simply has no usable data.
        return ExtractionOutcome(status=STATUS_FAILED, error=str(error))
    except Exception:
        # The unexpected failure (a bug in a plugin): log the traceback for us,
        # tell the client little. A broad catch is the point here.
        logger.exception("Extraction plugin for %s crashed", category)
        return ExtractionOutcome(status=STATUS_FAILED, error="Unexpected extraction error.")
