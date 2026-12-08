# ADR 0009 — Editing recipes by hand

- **Status:** accepted
- **Date:** 2026-12-08
- **Deciders:** Project Pocket team (2 people)

## Context

Extraction (ADR 0004, 0005, 0008) is often imperfect: missing amounts, an LLM guess, or a page
without recipe data. M4 asks that recipes, tags and notes can be edited in the web app, and that an
edit is "not silently overwritten by a later extraction" (issue #10). Three things could overwrite
it: a newer upload of the same page (`_update_if_newer`), the background worker, and "extract
again". The export branch (Mealie, CSV) reads the internal `Recipe` model, so an edited recipe has
to be stored in exactly that shape.

## Decision

1. **Edit the existing `Recipe` model; its shape does not change.** The recipe is stored in the same
   `extraction_data` column. The only API-visible addition is the value `"manual"` for `source`
   (additive: old clients that only know `script` and `llm` see a new value in an existing field,
   which the shared type guard now accepts).
2. **A new extraction status `"done"`, not a separate flag.** "done" means "the user confirmed this
   recipe". A status value needs no migration (the column is a plain string), shows in the item
   list and the recipe endpoint without a new field, and fits the badge ("Confirmed", green). A
   separate boolean would need a column, and every place that reads the status would have to read
   the flag as well, which is how protection bugs happen. Only `PUT /api/items/{id}/recipe` sets it.
3. **`source = "manual"` as well as the status.** The status protects the data; the source tells an
   export or the UI where the data came from (a hand-written recipe for a failed page has no
   script or LLM origin). The server sets it; a `source` sent by the client is ignored.
4. **Protection of "done".**
   - Upload (`_copy_payload`): the page's own fields still update, but a "done" item keeps its recipe
     and status and is not queued.
   - Worker: it only takes "pending" items, and its result is written with an UPDATE that requires
     "pending". An edit saved while an extraction is running therefore wins (tested).
   - `POST /api/items/{id}/extract`: 409 with a clear message for a "done" item, unless
     `?discard_edit=true`. The web app sends that only after an inline confirmation. A default of
     `false` means an old client can never discard an edit by accident.
5. **API (additive).** `PATCH /api/items/{id}` edits `tags` and `note` (fields that are left out stay
   unchanged); `PUT /api/items/{id}/recipe` replaces the recipe. Both are owner only (404 for others,
   like `get_recipe`). `PUT` validates with the `Recipe` model (422) and then `clean_manual_recipe`
   (trimmed text, no blank lines, http(s) image, ISO 8601 durations; a plain message as `detail`).
   It works for every status, so a failed page can get a hand-written recipe; for categories other
   than "recipes" it answers 409.
6. **`PATCH` sets `updated_at` to now.** An edit in the web app then counts as the newest version, so
   an older upload from the extension cannot overwrite the tags or note ("the most recent edit
   wins", as for uploads). `PUT` does not touch `updated_at`: the recipe is not part of the sync
   payload, and a newer page upload must still be applied. Side effect: a tag edit on an item that
   is still "pending" makes the worker drop its running result (the version changed); the item is
   simply extracted again, nothing is lost.
7. **No database change.** No Alembic migration.
8. **Web form.** Ingredients and steps are text areas (one per line; a step line starting with `# `
   names a section), durations are minutes, tags are comma separated. Simplest thing that is usable
   on a phone; no reordering widgets to build and test.

## Consequences

- A confirmed recipe is stable: re-extraction needs a deliberate, confirmed action.
- If the page changes on the site and the user syncs it again, the recipe does not follow; the user
  can discard the edit and extract again.
- A tag/note edit in the web app can be overwritten by a **newer** save in the extension (last
  write wins, as before). There is no merge.
- Category change by an upload of a "done" item keeps the recipe (rare; acceptable).
- Clients that list statuses must know "done". The shared type documents it; the list shows no badge
  for it (like "ok").
