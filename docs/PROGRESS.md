# Progress

Roadmap and status for Project Pocket. Tick a checkbox only when the **Definition of Done**
(`AGENTS.md` §8) is met, not when the code merely compiles.

Legend: `[x]` done · `[ ]` not started · `[~]` in progress.

## M0 — Scaffold (done)

Goal: a monorepo where every part installs, builds, runs and has at least one test.

- [x] pnpm workspace, shared tsconfig, ESLint + Prettier, EditorConfig, `.gitignore`, `.env.example`
- [x] `packages/shared` with the `Category` type and a Vitest test
- [x] `apps/extension`: WXT + React popup, empty background script, Chrome + Firefox builds, Vitest test
- [x] `apps/web`: React + Vite PWA start page, backend health call, Vitest tests
- [x] `backend`: FastAPI app factory, pydantic-settings, `/api/health`, SQLModel/Alembic wiring,
      documented `extraction/`, `llm/`, `exporters/` packages, pytest tests
- [x] Dockerfiles for backend + web, Compose stack with SQLite named volume
- [x] Docker-only developer toolchain (Node, pnpm, uv, Python) + Makefile
- [x] CI workflow (lint, format, type check, tests, both extension builds, web build)
- [x] README, architecture diagrams, this roadmap, ADR 0001 tech stack, `CLAUDE.md`

**Verified with:** `make verify` and `docker compose build` (see README).

## M1 — Local-first saving in the extension (done)

Goal: right-click a page, choose a category, save it locally; works offline.

- [x] Context menu `Save to Pocket ▸ category`, with one item per built-in and custom category
- [x] Save URL, title, favicon, metadata, category, tags, note and timestamps to
      `browser.storage.local`
- [x] Bounded page snapshot for M3: parsed JSON-LD + cleaned visible text, no full HTML
- [x] Repeated saves of the same normalised URL upsert the page (no silent duplicates)
- [x] Popup lists pages, searches, filters by category, opens links and deletes with confirmation
- [x] Popup recategorise, tag and note editing; custom category creation
- [x] Toolbar badge feedback (`✓` saved, `↻` updated, `!` error)
- [x] Cross-browser WebExtension APIs only (`browser.*`, Chrome + Firefox MV3 builds)
- [x] Vitest tests for shared model, storage, capture, menu/save flow and popup (62 tests)
- [x] Manual smoke test in Chromium and Firefox (load both builds, save/edit/delete a real page)

**Verified with:** `make lint`, `make typecheck`, `make format-check`, `make test` and
`make build-all`, plus the manual browser smoke test by the team. Decisions and data format are
documented in
[`decisions/0002-local-first-storage.md`](decisions/0002-local-first-storage.md).

## M2 — Sync and multi-user

Goal: an explicit sync sends local items to the self-hosted backend; every user sees only their own
pocket.

- [x] User accounts (registration/login) and session handling
- [x] `SavedItem` SQLModel model + first real Alembic migration
- [x] `POST /api/items` and `GET /api/items` scoped to the authenticated user
- [x] Optional Keycloak login via OpenID Connect
- [x] Shared API types and response guards in `packages/shared` (`@project-pocket/shared/api`)
- [x] Optional Keycloak connection and test container with a realm (Compose profile; checked with
      a real token)
- [x] Server deployment behind a reverse proxy, with persistent Keycloak (`docs/DEPLOYMENT.md`; runs
      on the home server)
- [x] Graphify skill for code navigation and a fixed task loop for agents (`AGENTS.md` §7, §9)
- [x] Agent harness: format and check hooks, reviewer subagent, `/task` `/review` `/devlog`, prompts
      and reflection, CI coverage limits and integration job (`docs/HARNESS.md`, ADR 0003)
- [x] Test coverage measured for backend and TypeScript, biggest gaps closed (`make coverage`,
      `make backend-coverage`)
- [x] Contract test: TypeScript API types match the backend (`api-contract.json`)
- [x] LDAP login as an alternative to Keycloak, chosen by `POCKET_AUTH_PROVIDER` (backend; not
      on the home server yet)
- [x] Integration test against a throwaway Docker stack, with Keycloak and LDAP
      (`make integration-test`)
- [x] Extension connection settings with local, Keycloak and LDAP login (tested in Chromium and
      Firefox against the home server; Firefox Keycloak login confirmed 2026-12-13, #5, #41)
- [x] Extension sync button with retry and conflict handling (no data loss offline) (tested in
      Chromium and Firefox against the home server)
- [x] Web app login (local, Keycloak and LDAP) and item list (#3, PR #28)
- [x] Automatic sync after saving and every 15 minutes, setting "Sync automatically" (#18; browser
      check by the humans pending)
- [x] Deleting a synced page deletes its server copy at the next sync: `DELETE /api/items/{id}`,
      tombstones for offline deletes, ADR 0012 (#19; browser check by the humans pending). A
      "Delete" button in the web app is a follow-up (not done).
- [x] M2 documentation: ADR 0006 for accounts and sync, `ARCHITECTURE.md` updated (#4)

**Acceptance criteria:**

- Saving a page still works offline and without an account; sync is optional and never blocks a save (automatic since #18).
- The extension can be linked to a self-hosted server with its URL and an account.
- Without Keycloak configuration, the whole stack works with local accounts only.
- With `POCKET_AUTH_PROVIDER=ldap`, users log in with their directory password; local accounts and
  registration are off.
- With Keycloak configured, a user can log in through it in the web app and in the extension in
  both browsers; a token from another client or issuer is rejected.
- A failed sync loses no local data and can be retried.
- Syncing the same page twice does not create a second item on the server.
- Two users each see only their own items, in the API and in the web app.

## M3 — Extraction (recipes first)

Goal: script-based extraction first, LLM only as a validated fallback.

- [x] Extraction plugin interface per project type (#6, PR #29)
- [~] Recipe plugin: schema.org JSON-LD done (#6); `recipe-scrapers` and HTML heuristics open
- [x] Pydantic validation of extracted recipes (#6)
- [x] LLM provider interface implementation (OpenAI-compatible provider) behind a config flag (#7)
- [ ] Tests with saved HTML fixtures; LLM mocked, no network
- [x] Background extraction: upload answers at once, an in-process worker extracts, retries for
      failed LLM requests, backfill, `POST /api/items/{id}/extract` (#43, ADR 0008; tested on the
      home server 2026-12-13)

**Acceptance criteria:**

- Synced recipe pages are processed automatically; no user action is needed.
- A page with valid schema.org/Recipe JSON-LD is extracted without calling an LLM.
- The LLM runs only after script-based extraction has failed, and the backend works without one.
- Every stored result passes schema validation; an invalid result is reported, never saved.
- The swappable provider is chosen by configuration, and API keys stay out of the repository.

## M4 — Browse & edit

Goal: the web app becomes the mobile-friendly pocket UI for browsing and editing recipes.

- [x] Category/tag filters, search, sorting (#8)
- [x] Item detail view (recipe ingredients/instructions) (#9)
- [~] Extraction status badge in the list (#42, #50; updated list layout awaits manual browser check)
- [x] Edit extracted recipes: form in the detail view, saved recipe is "done" (confirmed) and
      protected from uploads, worker and re-extraction; create a recipe by hand for a failed page
      (#10, ADR 0009; tested 2026-12-13)
- [x] Manual tags and notes (#10, same form)
- [x] Responsive/mobile check, PWA install test (#11, real phone, 2026-12-13)

**Acceptance criteria:**

- A user can find a saved item by search, category or tag, and sort the list.
- A recipe's ingredients and instructions can be read and edited; edits are validated and persist.
- Edited fields are not silently overwritten by a later extraction.
- All of the above works at phone width, and the PWA can be installed.

## M5 — Export

Goal: get data out of the pocket.

- [x] CSV export of one recipe (the item-list CSV is a follow-up)
- [x] Mealie export: download schema.org/Recipe JSON and manual push via Mealie's REST API
      (URL + token from environment, never committed)
- [x] Shopping-list export: merge ingredients of selected recipes, Markdown download and copy
      (#14, ADR 0011; manual browser check open)
- [x] Shopping list: lines of the same ingredient in different units are grouped (#57, ADR 0011
      rule 10; manual browser check open)
- [x] Tests for every exporter; no real Mealie instance required in tests

**Acceptance criteria:**

- A user can download their own recipes as CSV; other users' items are never included.
- A recipe can be sent to Mealie and appears there with its ingredients and instructions.
- A failed Mealie export shows a clear error and leaves the stored recipe unchanged.
- The Mealie URL and token are configured outside the repository.
- The actions appear in the web app only for items with a successfully extracted recipe.

## M6 — Polish & course deliverables

- [~] Web app visual polish (#51): design tokens with measured WCAG AA contrast, button variants,
  cards and headings, export buttons in the detail view (done in code; awaits the humans' visual
  check in both browsers and at phone width)
- [ ] End-to-end test (Playwright) (#15, ADR 0010; `make e2e` and a CI job implemented, waiting
      for review and a green CI run; extension E2E not included)
- [~] Error states, empty states, accessibility pass (#16): web app done in code (focus management,
  live regions, labels, landmarks, heading order, field errors); awaits the humans' keyboard
  walkthrough and screen reader check; the extension popup/options are not part of it yet
- [ ] Final documentation, exam-ready walkthrough, demo script

## Later

Planned direction after M6. These items need their own scope and acceptance criteria before work
starts.

- [ ] DIY projects: extraction plugin with bill of materials
- [ ] Lyrics: extraction plugin and lyrics analysis
- [ ] Video sources: transcripts via yt-dlp and Whisper
- [ ] GitHub repositories as a source
- [ ] Mobile app: wrap the PWA with Capacitor

## Backlog

The backlog now lives in GitHub Issues (label `idea`) in the course repository; the drafts
below were copied there on 2026-12-01 and are kept for reference.

New feature ideas are added here as ready-to-paste GitHub issue drafts before they are implemented.
Copy the title, description and acceptance criteria into GitHub Projects; do not implement directly
from the backlog without agreeing on scope.

### Side panel (#25)

Built 2026-12-13 (branch `feat/25-side-panel`, ADR 0015): shared popup UI in a Chrome side panel /
Firefox sidebar, opened by a popup button. Open: manual smoke test (README, "Smoke test for the
side panel").

### Storage usage and repair (#26)

Built 2026-12-13 (branch `feat/26-storage-usage`): "Storage" section on the extension settings page
(usage vs. 10 MB, largest pages, invalid records with download and confirmed repair). Open: manual
smoke test in Chrome and Firefox (README).

### JSON backup of the local pocket (#23)

Built 2026-12-13 (branch `feat/23-pocket-json-backup`): "Export pocket (JSON)" and "Import pocket"
on the settings page, merge by normalised URL (ADR 0014). Open: manual smoke test (README).

### Strip tracking parameters (#22)

Built 2026-12-13 (branch `feat/22-strip-tracking`): `lib/url.ts` deny list, applied to the stored
URL and the duplicate comparison; client only.

### Quick-save keyboard shortcut (#24)

Built 2026-12-13 (branch `feat/24-quick-save-shortcut`): `commands` entry `quick-save` (Alt+Shift+S),
"Quick-save category" on the settings page (default "Other"), same save flow and badge as the
context menu. Open: manual smoke test in Chrome and Firefox (README).

### Automatic sync

**Title:** `feat(extension): sync automatically after saving and on a timer`

**Description:** M2 syncs only when the user clicks "Sync now". Pages saved while connected could be
uploaded right away, and pending ones retried in the background.

**Decided (2026-11-29):** the team wants this. Before starting, change `AGENTS.md` §6 ("Sync to the
backend is an explicit, optional step") and the M2 acceptance criterion "sync is an explicit user
action"; saving must still work offline and without an account.

**Acceptance criteria:**

- Saving a page while connected starts a sync in the background; failures stay visible on the card.
- A periodic retry (`alarms` API, Chrome and Firefox) uploads pending pages, at most every 15 minutes.
- Offline or logged out, nothing is attempted and nothing is lost.
- Tests cover the trigger after saving, the timer and the offline case.

### Delete synced pages on the server

**Title:** `feat: delete a synced page on the server too`

**Status:** built, see ADR 0012 (#19); browser check by the humans pending.

**Description:** Deleting a page in the extension keeps its server copy (M2). Users should be able
to delete it on the server as well.

**Acceptance criteria:**

- `DELETE /api/items/{id}` removes only the caller's own item (404 for others).
- The extension's delete dialog offers "also delete on the server" for synced pages.
- A deletion made offline is sent with the next sync (stored as a tombstone).
- Tests cover ownership, the offline case and a page re-saved after deletion.

### Filter by tag and sort in the popup

**Title:** `feat(extension): add tag filter and sorting to the popup`

**Description:** The product vision lists sorting and filtering by category and tags. The popup
filters by category, but tags are only matched by the text search and the order is fixed to newest
first.

**Acceptance criteria:**

- The popup can filter by one tag, combined with the category filter and the search.
- Tag matching ignores case, as tag normalisation does.
- The list can be sorted at least by newest, oldest and title.
- Tests cover the combined filters and each sort order.

### Rename and delete custom categories

**Title:** `feat(extension): rename and delete custom categories`

**Description:** M1 can create custom categories, but they cannot be renamed or removed. Add
management controls that keep existing pages valid.

**Acceptance criteria:**

- Renaming a category changes only its label; existing pages keep the same category ID.
- Deleting a category asks what to do with its pages (move to `other` by default).
- The context menu and popup update after either operation.
- Tests cover both actions and a missing category definition on an existing page.

### Normalise tracking parameters before duplicate detection

**Title:** `feat(extension): strip tracking parameters when comparing saved URLs`

**Description:** Duplicate detection currently removes only the fragment. `utm_*`, `fbclid` and
similar parameters can create two records for the same page.

**Acceptance criteria:**

- A documented allow/deny list removes common tracking parameters without removing content IDs.
- Existing pages with the same normalised URL are merged without losing tags/notes.
- The popup warns before merging or shows a single updated result.
- Unit tests cover query strings that must stay distinct (`?id=`, pagination, search).

### Export and import the local pocket

**Title:** `feat(extension): export and import local pocket JSON`

**Description:** Local data is currently trapped in the browser profile. A JSON backup/restore is a
useful safeguard before sync and makes manual testing easier.

**Acceptance criteria:**

- Export downloads a versioned JSON file containing pages and custom categories.
- Import validates every record with the shared guards, merges by normalised URL and reports skipped
  records.
- No server or account is required.
- Tests use in-memory files/fixtures; no real downloads in unit tests.

### Quick-save keyboard shortcut

**Title:** `feat(extension): add a quick-save keyboard shortcut`

**Description:** Saving currently requires finding a page area, right-clicking and choosing a
category. Add a command that saves with a user-selected default category.

**Acceptance criteria:**

- `commands` manifest entry works in Chrome and Firefox.
- The default category is configurable in the popup.
- The same capture/save/badge workflow is reused (no duplicated save logic).
- Tests cover the command-to-save wiring and invalid/missing tab cases.

### Sidebar view for the pocket

**Title:** `feat(extension): add a sidebar/side-panel view`

**Description:** A popup closes when the user clicks the page. A persistent sidebar would make
browsing and sorting easier while reading.

**Acceptance criteria:**

- Chrome uses `sidePanel`; Firefox uses `sidebar_action` (or a documented cross-browser abstraction).
- The saved-page list component is shared with the popup, not copied.
- Both browsers are built and manually tested.
- An ADR records the extra permissions/API differences.

### Storage health and usage panel

**Title:** `feat(extension): show pocket storage usage and repair invalid records`

**Description:** Storage quota errors and corrupted records are handled defensively, but the user
cannot see how much space the pocket uses or which record was skipped.

**Acceptance criteria:**

- The popup shows approximate bytes used by pocket keys.
- Invalid records can be inspected and removed individually or exported for debugging.
- A full/over-quota state has a clear message and suggested action.
- Tests cover invalid records and quota failures without touching the real browser quota.
