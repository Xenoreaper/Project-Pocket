# ADR 0007 — Mealie and CSV export of a recipe

- **Status:** accepted
- **Date:** 2026-12-08
- **Deciders:** Project Pocket team (2 people)

## Context

Milestone 5 asks for a Mealie export and a CSV export. The internal storage format stays JSON
(AGENTS.md section 6): both exports are derived formats of one extracted recipe.

Mealie has no single plain "import this file" format. Its importer
(`POST /api/recipes/create/html-or-json`, used by the paste-import in its UI) accepts:

1. **A schema.org/Recipe document** — one object with `@context`, `@type`, `recipeIngredient`,
   `recipeInstructions`, … Mealie rebuilds the recipe through its normal scraper.
2. **A complete native Mealie dump** — only recognised with Mealie-specific `slug`, `groupId` and
   ingredient `referenceId` values, which a foreign exporter would have to invent.

Our `Recipe` model is already modelled after schema.org/Recipe, so option 1 needs no new mapping
knowledge and stays stable across Mealie versions.

Questions: which format, how does the file reach Mealie, what does the CSV contain, and how is the
Mealie instance configured?

## Decision

1. **Mealie export = schema.org/Recipe JSON-LD** (`app/exporters/mealie.py`). Steps with a section
   become `HowToSection` objects; consecutive steps share a section, and a repeated section later in
   the recipe starts a second object so the order is preserved. Optional fields that are empty are
   left out instead of exported as `null`.
2. **Two user actions, no automatic sync.** `GET /api/items/{id}/export/mealie` returns the JSON as a
   download; `POST /api/items/{id}/export/mealie` sends the same object to Mealie and returns the new
   slug. Exporting never changes the stored recipe. A push is always a manual click, never part of
   saving or syncing.
3. **CSV = one row per recipe** (`app/exporters/recipe_csv.py`): name, description, yield, times,
   ingredients, steps, source URL, tags. Lists are joined with `|`; the `csv` module quotes fields
   that need it. Cells that start like a spreadsheet formula get a leading apostrophe, because the
   text comes from arbitrary web pages and must not execute when the file is opened. An item-list CSV
   covering other project types is a later follow-up.
4. **Both endpoints are owner-only** and answer 404 for another user's item. Without a successful
   extraction they answer 409 with a readable message.
5. **The push goes through Mealie's own importer** (`POST /api/recipes/create/html-or-json` with the
   JSON as a string), not through Mealie's internal recipe schema. This is the same path as its
   paste-import, so a newer Mealie keeps accepting it.
6. **Configuration from the environment:** `POCKET_MEALIE_URL` and `POCKET_MEALIE_TOKEN`. Both empty
   disables the push (503 with a clear message) while downloads keep working; setting only one is
   refused at startup. The token is a secret and lives only in `.env`.
7. **`httpx` becomes a runtime dependency** (it was already installed for FastAPI's `TestClient`), so
   the push tests use `httpx.MockTransport` and never need a real Mealie instance.

## Consequences

- Positive: the export is portable (any schema.org consumer can read it), the internal model does not
  change, and tests need no network or Mealie server.
- Positive: the web app shows three explicit actions per extracted recipe — download Mealie JSON,
  download CSV, send to Mealie — so the user always sees what happened.
- Negative: Mealie re-parses ingredients and times from the schema.org text, so its own food/unit
  objects and notes are not preserved. A lossless native dump would couple us to Mealie's IDs.
- Negative: a push needs a reachable Mealie instance and blocks the request for up to 30 seconds; a
  background job would be the next step for bulk pushes.
- The Mealie URL is an operator setting, not user input; there is no per-user Mealie account yet.

## Alternatives considered

- **Native Mealie dump** — lossless, but needs invented `slug`/`groupId`/`referenceId` values and
  breaks when Mealie's schema changes; rejected for the first version.
- **Automatic push during sync** — surprising, needs Mealie to be reachable while saving, and would
  make saving depend on a second service; rejected (local-first principle).
- **CSV with one row per item** — broader, but the request was a recipe export; deferred.
- **Bulk ZIP export** — Mealie can import a zip, but paging and error handling would make the first
  step much larger; deferred.
