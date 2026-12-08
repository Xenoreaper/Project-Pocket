"""
The extraction plugin interface and the result type.

A plugin is any object with a `category` and an `extract()` method. We use a
`Protocol` (structural typing): a class counts as a plugin if it has these
members, without inheriting from anything. That keeps plugins simple to write.
"""

from dataclasses import dataclass
from typing import Any, Protocol

from pydantic import BaseModel

# The states stored with an item. Plain strings, so they are easy to read in the
# database and in JSON. "pending" means "queued for the background worker": the
# upload only stores the page, `app/extraction/worker.py` extracts it later.
STATUS_PENDING = "pending"
STATUS_OK = "ok"
STATUS_FAILED = "failed"
STATUS_NOT_APPLICABLE = "not_applicable"
# The user edited (or wrote) the recipe by hand and so confirmed it. It is protected:
# no upload, worker run or "extract again" replaces it without an explicit discard
# (ADR 0009). Only `PUT /api/items/{id}/recipe` sets it.
STATUS_DONE = "done"


class ExtractionError(Exception):
    """Raised by a plugin when the page has no usable data; the message is stored."""


class RetryableExtractionError(ExtractionError):
    """
    The extraction failed for a reason that may go away: the LLM request itself
    broke (timeout, network, provider error). The worker tries again later.

    A subclass, so every `except ExtractionError` still catches it. Everything else
    ("no recipe", invalid answer) is final: asking again would give the same result.
    """


class ExtractionPlugin(Protocol):
    """What every plugin provides."""

    # The category ID this plugin handles, e.g. "recipes".
    category: str

    def extract(self, snapshot: dict[str, Any]) -> BaseModel:
        """
        Read structured data out of a snapshot.

        Args:
            snapshot: the stored `PageSnapshot` as a dict (`jsonLd`, `text`, ...).

        Returns:
            A validated Pydantic model. Validation is part of the contract: only
            data that passed it is ever stored.

        Raises:
            ExtractionError: if the page has no usable data.
        """
        ...


@dataclass
class ExtractionOutcome:
    """The result of one extraction run, ready to be stored on an item."""

    status: str
    # Set only when `status` is "ok".
    data: BaseModel | None = None
    # Set only when `status` is "failed". Safe to show to the user.
    error: str | None = None
    # True only for a "failed" result that a retry may fix (see
    # `RetryableExtractionError`). The worker reads it; it is never stored.
    retryable: bool = False
