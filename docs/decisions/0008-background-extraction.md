# ADR 0008 — Extraction in the background

- **Status:** accepted
- **Date:** 2026-12-08
- **Deciders:** Project Pocket team (2 people)

## Context

`POST /api/items` ran `run_extraction` inside the request (ADR 0004, ADR 0005). With the LLM
fallback on, one page can take up to `POCKET_LLM_TIMEOUT_SECONDS`, so syncing 15 pages took
minutes. A failed LLM request was stored as `failed` and never retried, and pages synced before
extraction existed (status NULL) were never extracted. ADR 0004 and 0005 already named a background
queue as the next step.

## Decision

1. **The upload only queues.** It stores the page with `extraction_status = "pending"` and answers
   at once. A category without a plugin gets `not_applicable` directly.
2. **The queue is the database.** "Pending" is a status on the item row. Nothing else holds work, so
   a restart of the server loses nothing.
3. **An in-process worker thread** (`app/extraction/worker.py`), started in the FastAPI lifespan,
   polls for pending items and extracts them one at a time. A thread, not an asyncio task, because
   `run_extraction` is blocking code (a synchronous HTTP call); an asyncio task would freeze the
   event loop. The thread is a daemon, so it never keeps the process alive.
4. **Stale results are dropped.** The result is written with a conditional UPDATE that requires the
   same `updated_at` and status `pending`. A newer upload resets the item to pending, so its result
   is never overwritten by the old extraction.
5. **Retries for transient errors only.** A failed LLM request (timeout, network, provider error)
   raises `RetryableExtractionError`; the worker keeps the item pending and tries again after
   30 s, then 60 s, 3 attempts in total. "No recipe" and invalid answers are final. State lives in
   two new nullable columns (`extraction_attempts`, `extraction_next_attempt_at`, migration 0004,
   additive), not in memory, so a restart does not forget a waiting retry.
6. **Backfill:** at worker start, items with status NULL are set to pending (or `not_applicable`).
7. **`POST /api/items/{id}/extract`** queues one of the user's items again (404 for others').
8. **Configuration:** `POCKET_EXTRACTION_WORKER_ENABLED`, `POCKET_EXTRACTION_POLL_SECONDS`,
   `POCKET_EXTRACTION_RETRY_BASE_SECONDS`. Tests call `process_pending_once` directly and do not
   start the thread.

## Consequences

- Upload time no longer depends on the LLM. The web app shows "Extracting…" until the worker is done.
- Polling every 2 s on a SQLite file is cheap for a personal pocket; no extra service to run.
- One worker per process. With several uvicorn processes each would run a thread; the conditional
  UPDATE keeps data consistent, but two threads could extract the same item twice (and count an attempt twice). We run one process.
- An in-flight result is dropped only if the item was _uploaded_ again (new `updated_at`). Queuing
  an already pending item with `POST .../extract` does not drop it; the snapshot is the same, so
  the result is still correct.
- If the server stops during an extraction, the item is still pending and is simply extracted again.
- Items stay pending forever if the worker is switched off.

## Alternatives considered

- **Synchronous in the request (the old way)** — simple, but the upload waits for every LLM call, and
  there is no way to retry.
- **FastAPI `BackgroundTasks`** — runs after the response, but the work list lives in memory: a restart
  loses it, and there is no retry or backfill. We would need the database status anyway.
- **External queue (Celery, RQ with Redis)** — robust and scalable, but a second service, a new
  dependency and more operations for a personal pocket of a few hundred items. Rejected as overkill;
  the database status can be moved to a real queue later if the load ever needs it.
