# ADR 0003 — Extraction plugins, synchronous run and storage of the result

- **Status:** accepted
- **Date:** 2026-12-01
- **Deciders:** Project Pocket team (2 people)

## Context

Milestone 3 turns saved pages into structured data. The first project type is recipes; DIY projects
and lyrics follow. AGENTS.md section 6 asks for one plugin per project type, script-based extraction
first, an LLM only as a fallback, and Pydantic validation of every result.

Questions: how do plugins look, when do they run, where is the result stored, and how do clients get it?

## Decision

1. **Plugin = a class with `category` and `extract(snapshot)`**, described by a `typing.Protocol`
   (`app/extraction/base.py`). `extract` returns a validated Pydantic model or raises `ExtractionError`.
2. **Registry = a plain dict** `PLUGINS: category -> plugin` in `app/extraction/__init__.py`. A new
   project type is one class plus one line. No auto-discovery: with a handful of plugins it would only
   hide where things come from.
3. **`run_extraction()` never raises.** Result states: `ok` (data), `failed` (short message),
   `not_applicable` (no plugin for the category, e.g. `diy` or custom categories). A plugin bug is
   logged and stored as `failed`, so an upload can never fail because of extraction.
4. **Runs synchronously in `POST /api/items`**, for every accepted version (new item or newer update);
   an ignored stale upload does not touch the stored result. The recipe plugin only walks a small
   dict (the snapshot is capped at 200 KB), so it takes microseconds. A background queue becomes
   worthwhile when an LLM or network call is added.
5. **Stored on `saved_items`** in three nullable columns (`extraction_status`, `extraction_data` JSON,
   `extraction_error`), migration 0003, additive only. One result per item is all we need; a separate
   table would add a join without a use case. Old rows keep NULL ("never extracted").
6. **Exposed by `GET /api/items/{id}/recipe`** (owner only, 404 for anything else, same answer as for
   a missing item). `ItemResponse` only gets the small `extractionStatus`. Recipes can be large, so
   they stay out of list pages.
7. **The recipe format** (`Recipe`, `RecipeStep`) is modelled after schema.org/Recipe, camelCase in
   JSON. Times stay ISO 8601 strings (`PT1H30M`) because that is what schema.org says and parsing is
   only needed by exporters. Invalid times become `null` instead of failing the recipe. A recipe needs
   a name and at least one ingredient or step.

## Consequences

- Positive: simple to explain and test; no new dependency; failures are visible to users.
- Negative: results of existing items appear only after the next newer upload (a re-extract endpoint,
  `POST /api/items/{id}/extract`, is planned); `recipe-scrapers` and HTML heuristics for pages without
  JSON-LD are a follow-up that needs the team's OK for the dependency.

## Alternatives considered

- **Separate `extractions` table** — more flexible (history, several results per item), but more code
  and a join; deferred until needed.
- **Recipe inside `ItemResponse`** — one request fewer, but bloats every list page; rejected.
- **Background task / queue** — needed later for LLM calls; unnecessary complexity today.
- **Abstract base class instead of Protocol** — equivalent; the Protocol needs no inheritance.
