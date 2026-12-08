"""
The background extraction worker.

The upload (`POST /api/items`) only stores a page and marks it "pending". This
module does the slow part afterwards: it picks up pending items one at a time, runs
`run_extraction` (script first, LLM only as a fallback) and stores the result.

Design choices (full reasoning in docs/decisions/0008-background-extraction.md):

* The queue is the database. "pending" is a status on the item row, so a restart of
  the server loses nothing: the worker simply finds the same rows again. This is also
  why FastAPI's `BackgroundTasks` are not used: they live in memory and vanish with
  the process.
* The worker is a plain daemon *thread* started in the app's lifespan. `run_extraction`
  is blocking code (a synchronous HTTP call to the LLM), so an asyncio task would only
  freeze the web server's event loop. A thread runs it on the side. A daemon thread
  does not keep the process alive when the server stops.
* One item at a time, in one process. That keeps load on the LLM provider low and
  makes the code easy to follow. (Running several uvicorn workers would start several
  threads; the conditional write below still keeps results consistent.)
* `process_pending_once` does one unit of work and is called both by the loop and
  directly by the tests, so tests need neither sleeping nor threads.
"""

import logging
import threading
from datetime import datetime, timedelta

from sqlalchemy import Engine, or_, update
from sqlmodel import Session, select

from app.config import get_settings
from app.extraction import initial_status, run_extraction
from app.extraction.base import STATUS_PENDING
from app.llm.base import LLMProvider
from app.models import SavedItem, utc_now

logger = logging.getLogger(__name__)

# Total attempts for an item whose LLM request keeps failing (network, timeout,
# provider error). "No recipe" and invalid answers are final after the first run.
MAX_ATTEMPTS = 3


def reset_extraction(item: SavedItem) -> None:
    """
    Queue an item for (re-)extraction: set its start status and clear old results.

    Used on every accepted upload, by "extract again" and by the backfill. Items of
    a category without a plugin become "not_applicable" at once, all others
    "pending". The caller commits.
    """
    item.extraction_status = initial_status(item.category)
    item.extraction_data = None
    item.extraction_error = None
    item.extraction_attempts = None
    item.extraction_next_attempt_at = None


def queue_unextracted(session: Session) -> int:
    """
    Backfill: queue every item that was never extracted (status NULL).

    Items synced before extraction existed have no status. This gives them one, so
    the worker extracts them. It is safe to run repeatedly: once an item has a
    status it is not touched again.

    Returns:
        How many items were queued.
    """
    items = session.exec(
        select(SavedItem).where(SavedItem.extraction_status.is_(None))  # type: ignore[union-attr]
    ).all()
    for item in items:
        reset_extraction(item)
        session.add(item)
    session.commit()
    return len(items)


def process_pending_once(
    session: Session,
    llm: LLMProvider | None = None,
    now: datetime | None = None,
) -> bool:
    """
    Extract the oldest due "pending" item and store the result.

    Args:
        session: an open database session (the worker opens one per round).
        llm: provider for the LLM fallback; None means the configured one. Tests
            pass a fake.
        now: the current time as naive UTC; tests pass a fixed value to step through
            the retry delays without sleeping.

    Returns:
        True if an item was processed, False if nothing was due.

    A failed LLM request is retried with a growing delay up to `MAX_ATTEMPTS` times
    in total. The result is written only if the item was not changed meanwhile.
    """
    # An injected `now` (tests) is used for every time calculation; otherwise the
    # clock is read again after the extraction, because an LLM call can take a minute
    # and the retry delay must count from the moment it failed, not from its start.
    injected_now = now
    now = now or utc_now()
    # "Due" = pending and not waiting for a retry delay. Oldest upload first.
    item = session.exec(
        select(SavedItem)
        .where(
            SavedItem.extraction_status == STATUS_PENDING,
            or_(
                SavedItem.extraction_next_attempt_at.is_(None),  # type: ignore[union-attr]
                SavedItem.extraction_next_attempt_at <= now,  # type: ignore[operator]
            ),
        )
        .order_by(SavedItem.synced_at, SavedItem.id)  # type: ignore[arg-type]
        .limit(1)
    ).first()
    if item is None:
        return False

    # Copy what we need out of the row, then end the transaction: the extraction
    # below may take a minute (LLM), and no database lock should be held meanwhile.
    item_id, version = item.id, item.updated_at
    category, snapshot = item.category, item.snapshot
    attempts = (item.extraction_attempts or 0) + 1
    session.rollback()

    # Never raises: every problem becomes a "failed" outcome (see run_extraction).
    outcome = run_extraction(category, snapshot, llm)
    finished_at = injected_now or utc_now()

    if outcome.retryable and attempts < MAX_ATTEMPTS:
        # The LLM request itself failed: stay "pending", but wait. The delay doubles
        # with every attempt (base, 2 * base, ...).
        delay = get_settings().extraction_retry_base_seconds * 2 ** (attempts - 1)
        values: dict[str, object] = {
            "extraction_status": STATUS_PENDING,
            "extraction_data": None,
            "extraction_error": None,
            "extraction_attempts": attempts,
            "extraction_next_attempt_at": finished_at + timedelta(seconds=delay),
        }
        logger.info("Extraction of item %s failed (attempt %d), retrying", item_id, attempts)
    else:
        values = {
            "extraction_status": outcome.status,
            # `by_alias` gives camelCase, the same JSON the API returns.
            "extraction_data": outcome.data.model_dump(by_alias=True) if outcome.data else None,
            "extraction_error": outcome.error,
            "extraction_attempts": attempts if outcome.retryable else None,
            "extraction_next_attempt_at": None,
        }

    # A conditional UPDATE: it matches only if the item still has the version we
    # extracted (`updated_at`) and is still pending. If the user saved a newer
    # version meanwhile (a new upload resets the item to "pending"), the row does
    # not match, this result is dropped, and the next round extracts the new text.
    # Doing the check inside the UPDATE (not "read, compare, write") leaves no gap
    # for an upload to slip in between. (A re-queue by `POST .../extract` of an item
    # that is already pending does not change `updated_at`, so an in-flight result
    # still lands. That is harmless: the snapshot is the same.)
    result = session.execute(
        update(SavedItem)
        .where(
            SavedItem.id == item_id,  # type: ignore[arg-type]
            SavedItem.updated_at == version,  # type: ignore[arg-type]
            SavedItem.extraction_status == STATUS_PENDING,  # type: ignore[arg-type]
        )
        .values(**values)
    )
    session.commit()
    if result.rowcount == 0:  # type: ignore[attr-defined]
        logger.info("Item %s changed during extraction; result dropped", item_id)
    return True


class ExtractionWorker:
    """
    A background thread that keeps calling `process_pending_once`.

    Started and stopped by the app's lifespan (`app/main.py`).
    """

    def __init__(self, engine: Engine, poll_seconds: float) -> None:
        """
        Args:
            engine: the database to work on.
            poll_seconds: how long to wait when no item is due.
        """
        self._engine = engine
        self._poll_seconds = poll_seconds
        # An Event is a thread-safe flag; `wait(timeout)` doubles as an
        # interruptible sleep, so stopping does not wait for a full poll interval.
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="extraction-worker", daemon=True)

    def start(self) -> None:
        """Start the thread."""
        self._thread.start()

    def stop(self) -> None:
        """Ask the thread to finish and wait briefly for it."""
        self._stop.set()
        # The thread may sit in a slow LLM call; do not hold up shutdown for it.
        self._thread.join(timeout=5)

    def _run(self) -> None:
        """Backfill once, then process pending items until stopped."""
        try:
            with Session(self._engine) as session:
                queued = queue_unextracted(session)
            if queued:
                logger.info("Queued %d items that were never extracted", queued)
        except Exception:
            logger.exception("Backfill of unextracted items failed")

        while not self._stop.is_set():
            worked = False
            try:
                # A fresh session per round: no state is carried over.
                with Session(self._engine) as session:
                    worked = process_pending_once(session)
            except Exception:
                # E.g. the database is briefly locked. Log it and try again later;
                # the thread must never die silently.
                logger.exception("Extraction worker round failed")
            if not worked:
                self._stop.wait(self._poll_seconds)
