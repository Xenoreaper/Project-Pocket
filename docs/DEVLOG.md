# Development log

Where the project stands and what was done, in order. `docs/PROGRESS.md` holds the plan (milestones,
acceptance criteria, backlog); this file records what actually happened.

**How to keep it:** after every task, rewrite "Current state" and add an entry at the top of the
log: date, who, what and why, how it was verified, what is next. Facts only; say when something is
unverified. Most work is pair programming by `Tsunamie1337` and `Xenoreaper` with Claude Code as the
coding agent, following `AGENTS.md`.

## Current state

- **Side panel (#25):** built and tested (`make verify`, `make build-all`; both manifests checked:
  Chrome `side_panel` + permission `sidePanel`, Firefox `sidebar_action`); real-browser smoke test
  (README, "Smoke test for the side panel") open.
- **Storage usage and repair (#26):** built and tested (`make verify`, `make build-all`); real-browser
  smoke test (README, "Smoke test for storage usage and repair") open.

- **JSON backup (#23):** built and tested; export/import on the settings page (ADR 0014). The
  browser smoke test (README, "Smoke test for the backup") is open.

- **Sign-up page (#27):** built and tested; the look in a real browser is unchecked.
- **Web delete (#62):** built and tested (Vitest); "Delete" in the web detail view with an in-page
  confirmation. Waiting for a real-browser check.
- **Delete sync (#19):** built and tested (`make verify`, `make build-all`); the browser smoke test
  (README, "Smoke test for deleting synced pages") is still open. Deleting a synced page in the
  extension now deletes the server copy at the next sync (ADR 0012).
- **Milestone:** M2 and M3 done; M4 implemented, with the status badge's updated list layout still
  awaiting a real-browser check; M5 export of single recipes done (Mealie JSON, CSV, push), shopping
  list (#14) done, ingredient grouping (#57) built; M6 started (Playwright E2E #15 built, waiting for review; contrast and buttons
  #51 built).
- **Works (tested by the humans 2026-12-13, Chromium + Firefox + phone):** saving and automatic
  sync; Keycloak login in Firefox without a per-install origin; background extraction with status
  badges, "Try again" and backfill of old items; editing recipes, tags and note with protection of
  edited recipes; Mealie JSON and CSV downloads; the web app at phone width and as installed PWA.
- **Status badge (#50):** the full status badge lives in the list (web app), not the detail view.
  `GET /api/items` carries a small summary per item (`recipeSource`, `recipeProblems`,
  `extractionError`). The list layout still needs a real-browser and phone-width check.
- **Contrast and buttons (#51):** done in code (tokens, button variants, exports also in the detail
  view); the visual check in both browsers and at phone width is open.
- **Tracking parameters (#22):** built and tested; stripped from the stored URL and the duplicate
  comparison (client only); browser smoke test open.

- **States and accessibility (#16):** the web app got a pass for empty/error/loading states, focus
  management, labels and landmarks (branch `feat/16-states-a11y`, pull request pending). The
  keyboard walkthrough and a screen reader check by the humans are open; the extension popup and
  options were not touched.
- **Quick save (#24):** shortcut Alt+Shift+S and "Quick-save category" built; real-browser smoke test
  (README) open.
- **Next:** one combined manual check at the end (badges, new look, keyboard walkthrough,
  shopping list groups, delete sync, quick save, Mealie push); final docs (#17).
- **Open checks:** the status-badge layout in a real browser and at phone width; "Send to Mealie"
  against a real Mealie instance (teammate); Excel's handling of the UTF-8 CSV without BOM (only if
  Excel is used); the shopping list (select 2-3 recipes, check merged amounts,
  download, copy, phone width) on the real server.
- **Open risk:** one laptop miscomputes Argon2 (see 2026-11-27); the home server is not affected.

## Log

### 2026-12-13: Side panel / sidebar (#25)

- Why: a popup closes on a click in the page; a panel stays.
- Done: WXT `sidepanel` entrypoint rendering the popup `App` with `layout="sidepanel"`;
  `lib/side-panel.ts` opens it (Firefox `sidebarAction.open()`, Chrome `sidePanel.open`) from a
  popup button; ADR 0015. New Chrome manifest permission: `sidePanel`.
- Verified: Vitest for the helper (both variants), the popup button and the panel entry;
  `make verify`; `make build-all` and both manifests read. Not verified: real browsers (cannot run
  them). The popup fetches its window id on mount, so `open()` is called synchronously in the click
  (no await before it; the button is disabled until the id is known); that the browsers accept it
  still needs the real-browser check.
- Next: humans run the smoke test.

### 2026-12-13: Pocket storage usage and repair of invalid records (#26)

- Why: quota errors and corrupted records were handled silently; users could not see either.
- Done: `lib/storage-health.ts` (scan and repair) and a "Storage" section on the settings page.
  Usage uses `getBytesInUse` where it exists (Chrome) and a JSON-size estimate otherwise (Firefox
  has no such method); quota shown as the nominal 10 MB. Invalid records (wrong shape, key does not
  match id, tombstone of a page that still exists) are listed with a reason; "Repair" asks in the
  page, and a JSON download of the flagged records is offered first. Only page, category and
  tombstone keys can be removed; login and settings keys are never touched.
- Verified: Vitest (usage with and without `getBytesInUse`, each invalid kind, repair removes only
  flagged records, connection untouched). Not verified: the real browsers (download, layout).
- Not done: the popup does not show the usage (the settings page does); "orphaned sync states" are
  not detectable locally and were left out.
- Next: manual smoke test.

### 2026-12-13: JSON backup of the local pocket (#23)

- Why: the pocket exists only in the browser profile; a file backup protects it without a server.
- What: `apps/extension/lib/backup.ts` (build/export, parse and validate, plan = preview, apply) and
  a "Backup" section on the settings page. Merge by normalised URL, newest `updatedAt` wins, nothing
  deleted, imported pages unsynced. No tokens or server address in the file. ADR 0014, README.
- Verified: Vitest in `lib/backup.test.ts` and `OptionsApp.test.tsx` (export content, validation,
  merge rules, preview, error path); `make verify` and `make build-all` (see the pull request).
  Not verified: real download and file picker in Chrome and Firefox (README smoke test).
- Next: manual smoke test; conflicts expected with #22 (`storage.ts`) and #26 (options page).

### 2026-12-13: Tracking parameters are stripped from saved URLs (#22)

- Why: duplicate detection removed only the fragment, so `?utm_source=...`, `fbclid`, YouTube `si=`
  and similar parameters created a second record for the same page.
- What: new pure module `apps/extension/lib/url.ts` with an explicit deny list (`utm_*`, `fbclid`,
  `gclid`, `dclid`, `msclkid`, `yclid`, `mc_cid`, `mc_eid`, `igshid`, `igsh`, `ref_src`, `_ga`, ...;
  `si` only on YouTube hosts). `normalizeUrl` in `storage.ts` calls it, so the cleaned URL is both
  compared and stored (the page still works; `v`, `t`, `id`, `page`, `q` and a bare `ref` stay).
  Old records with tracking parameters are matched through the same function and merged on the next
  save with tags and note kept; the popup shows its usual single updated result. Client only: the
  backend is unchanged. A page already synced under its old URL gets a new server item at the next
  sync (the old one stays until deleted); no ADR, no backend change.
- Verified: `make verify`, `make build-all`; unit tests for many real URLs, idempotence, kept
  parameters and the merge. Not verified: real-browser smoke test (README).
- Next: manual check.
  \=======

### 2026-12-13: Sign-up page in the web app (#27)

- Why: local accounts could only be created with `curl`.
- What: `SignUpView.tsx` (username, password, repeat) opens from a "Create account" button on the
  login form, shown only when `GET /api/auth/config` has `registrationEnabled` (the backend flag
  already existed, so no backend or contract change). Client checks mirror `RegisterRequest`;
  errors use `aria-invalid`, `aria-describedby`, `role="alert"` and move the focus to the first
  invalid field. Server errors (409, 403, 422) are shown. After a successful registration the app
  logs in with the same credentials (simpler than a "now log in" step). New `registerAccount` in
  `pocketApi.ts`; one E2E test registers through the form.
- Verified: Vitest (`SignUpView.test.tsx`: hidden when closed, validation, mismatch, 409, success);
  see the pull request for `make verify` and `make e2e`. Not verified: look in a real browser and
  at phone width.
- Next: review and manual check.

### 2026-12-13: Delete a saved page in the web app (#62)

- Why: #19 added `DELETE /api/items/{id}`, but the web app had no Delete button.
- What: `deleteItem` in `pocketApi.ts`; `ItemDetail.tsx` has a Delete button, an in-page question
  (`role="alertdialog"`, no `window.confirm`) that warns the extension may upload the page again
  (ADR 0012), focus moves to "Keep it" and back to "Delete" on cancel. Success and 404 (already
  gone) go back to the list, which reloads; 401 uses the expiry handling; other errors show
  `role="alert"`.
- Verified: `src/ItemDelete.test.tsx` (6 tests: ask, cancel, success, 404, error, 401);
  `make verify` green. Delete is hidden while the edit form is open (reviewer finding).
  Not verified: real browser.

> > > > > > > hse/main

### 2026-12-13: Error and empty states, accessibility pass of the web app (#16)

- Why: acceptance criteria of #16: every list and form has an empty and an error state, keyboard
  navigation and labels checked, contrast checked.
- Focus: the detail view focuses its title when it opens; "Back to the list" returns focus to the
  card's Details button (`focusItemId` prop of `ItemList`, kept in `App`); paging focuses the
  (visually hidden) results heading; the shopping list panel focuses its heading when the merged
  list appears; the edit form focuses its heading, then the first invalid field (or the error
  text for server errors) after a failed save, and the Edit button when it closes; a failed login
  refocuses the username field; the discard question focuses "Keep my edit".
- Semantics: `role="status"` on loading and empty texts, `role="alert"` on errors (also in
  `BackendStatus`), `aria-invalid` + `aria-describedby` on invalid fields (login, edit form),
  a hidden `h2` so the list's headings go h1, h2, h3 without a gap, a skip link, `<main id>`,
  and an `Export: <title>` group around each card's export buttons (button names stay unchanged).
- Refactor: `canExportItem` moved to `exportHelpers.ts`; `showsBadge`, `truncate` and the badge
  texts to `badgeHelpers.ts`. This removes the three `react-refresh/only-export-components`
  warnings.
- Contrast: the web app has one dark theme; its measured ratios (all >= AA) are documented in
  `styles.css` since #51. Not re-measured with a tool.
- Tests: new `a11y.test.tsx`; three existing tests changed their expected text (the empty-state and
  shopping-list messages are longer now).
- Verified: `make verify` and `make e2e` green. **Not verified:** keyboard-only use in a real
  browser, a screen reader, phone width.

### 2026-12-13: Shopping list groups the same ingredient across units (#57)

- Why: the first real test of #14 left "1 tsp salt", "1 Prise Salz" and "1 TL Salz" (and "0.75 cup
  panko" / "150 g Panko") spread over the list.
- What: `ingredient_key` in `backend/app/exporters/shopping_list.py` builds a key per line (lower
  case, no accents, bracket and comma notes ignored, a few plural rules on the last word, a
  10-word German/English synonym table). Lines with the same key are placed together: lines with
  an amount first (by unit), then lines without. The merge itself is unchanged: nothing is
  converted or added across units. The API adds `group` to each line (additive); Markdown puts a
  blank line around groups of several lines (still one `- [ ]` per line); the web panel marks
  such groups with a bar on the left. ADR 0011 rule 10 records the rules and limits. The real test
  lines are a pytest fixture.
- Verified: `make verify` (see the pull request for the result); backend and Vitest tests for the
  fixture, plural and synonym cases, false-merge guards, ordering and Markdown. Not verified:
  the real browser and phone look of the grouping (the humans tick the same three recipes again
  and compare with the earlier list).
- Next: manual check, then #16 and #17.

### 2026-12-13: Deleting a synced page deletes it on the server too (#19)

- Why: ADR 0006 left deletions out; a deleted page stayed on the server.
- Backend: `DELETE /api/items/{id}` (owner only, 204; 404 for unknown and foreign IDs; the delete
  wins even over edits made on the server). The contract snapshot was refreshed.
- Extension: `deletePage` writes a tombstone (`pocket:v1:deleted:<id>`) for pages with a server
  copy; `syncPages` sends the deletions BEFORE the uploads (a re-saved URL would otherwise merge into
  the old server item). 204/404 remove the tombstone, offline/5xx keep it and stop, 401 logs out, other
  4xx keep it without blocking uploads. Auto sync reacts to a new tombstone. Logout clears tombstones.
  `SyncState` `pending` now keeps the optional `serverId`, so edit-then-delete still finds the copy.
  The popup confirmation says the server copy is deleted at the next sync. `SyncSummary` has a new
  field `deleted`.
- Decisions and limits: ADR 0012 (the web app does not delete yet, so an item deleted there is
  re-uploaded if the extension still has the page and edits it).
- Verified: `make verify` (backend 376 tests, extension/shared/web Vitest with coverage) and
  `make build-all` green. **Not verified:** the real browsers (Chrome, Firefox) and a real server;
  smoke test in the README.
- Expected conflicts: `apps/extension/entrypoints/background.ts` was not changed here.
- Next: confirm in the browsers; a Delete button in the web app (follow-up).

### 2026-12-13: Quick-save keyboard shortcut (#24)

- Why: saving needed a right-click and a category choice every time.
- Manifest change: `commands.quick-save` with suggested key Alt+Shift+S (both browsers). A command
  shortcut grants `activeTab` for the tab (Chrome docs "activeTab"; MDN "activeTab permission",
  Firefox 63+), so no new permission is needed. Chrome needs Ctrl or Alt, Ctrl+Alt is forbidden; we
  know of no built-in Chrome/Firefox use of Alt+Shift+S (not checked on every OS and layout).
- `lib/quick-save.ts`: `handleCommand` (ignores other commands, takes the tab from the event or looks
  up the active tab, error badge without a tab) calls the existing `savePageFromMenu`, so capture,
  storage, badge and auto sync are unchanged. Forbidden pages fail in capture and show "!" as in the
  menu. Setting "Quick-save category" (`pocket:v1:settings:quickSaveCategory`), default "Other": a
  fixed default is predictable; "most recently used" would need a write on every save.
- Settings page: category dropdown, current shortcut from `commands.getAll()` and the hint where to
  change it. The issue said "in the popup"; the settings page was chosen as the place for settings.
- `background.ts`: one `commands.onCommand` listener (small change; conflicts expected with #19 only
  in the import and listener lines).
- Verified: Vitest (new tests in `quick-save.test.ts` and `OptionsApp.test.tsx`), `make verify`,
  `make build-all`; both built manifests contain the command. **Not verified:** the real shortcut in
  Chrome and Firefox (smoke test in the README).
- Next: humans run the smoke test.

### 2026-12-13: Clearer contrast, visible buttons, exports in the detail view (#51)

- Why: test-phase feedback: everything had the same colour, "Edit" looked like a plain box, and the
  export buttons existed only in the list.
- Design tokens in `apps/web/src/styles.css` (`--bg`, `--surface`, `--surface-raised`, `--border`,
  `--text`, `--muted`, `--accent`, `--accent-contrast`, `--danger`, `--warn`, `--ok`, `--info`). The
  measured contrast ratios sit in a comment next to them: text 15.7:1 and muted text 8.8:1 on the
  card surface, accent 7.3:1, control borders 4.3:1 (>= 3:1), button label on accent 7.9:1.
  The accent is now a light violet with dark label text (the old white-on-violet was too weak).
- Buttons: classes `.btn-primary` (filled: Edit, Save, Search, Log in, Send to Mealie),
  `.btn-secondary` (outlined: Back, Cancel, Details, downloads, Retry, Try again, ...), `.btn-danger`
  (filled red: "Yes, discard my edit"), with hover, `:focus-visible` ring, disabled state and
  `prefers-reduced-motion`. Replaces the old `.secondary` class. Links are underlined accent colour;
  cards have a lighter surface, outline and shadow; section headings in the detail view (`h4`) are
  larger, accent coloured with a rule.
- New `ExportActions.tsx` (+ `canExportItem`) owns the three export buttons and their feedback;
  `ItemList.tsx` (its export state and handler were removed) and `ItemDetail.tsx` (below the recipe,
  shown whenever a recipe is loaded, i.e. status ok/done) both use it. Behaviour change: the busy
  state is now per card, so exports of two different cards may run at the same time; before, all
  cards waited for one.
- Tests: `ExportActions.test.tsx` (component, variants, errors, busy, 401), detail view tests
  (visible for ok/done, hidden otherwise, download, push, errors, 401, variant classes).
- Verified: `make verify` and `make build` green. **Not verified:** the look in a real browser
  (Chrome, Firefox), at phone width and keyboard focus rings. #14 (shopping list) also edits
  `ItemList.tsx` and `styles.css`: expect a merge conflict.
- Next: the humans' visual check; then #14, #15, #16.

### 2026-12-13: Shopping list from several recipes (#14, M5)

- New workspace package `apps/e2e` (`@playwright/test` 1.66.0, approved by the humans) with 9
  tests, run in Chromium and Firefox (18 runs): login errors, login, session after reload, logout;
  list with badges; search, category and tag filters with reset; detail view with recipe; editing a
  recipe (Confirmed badge, survives a reload); Mealie JSON and CSV downloads with the recipe name.
- Pages are uploaded through the real `POST /api/items` (the extension cannot be driven by
  Playwright), the real background worker extracts them, every test uses its own random user.
- `make e2e` (`docker/e2e/run.sh`): throwaway Compose project `pocket-e2e` (ports 18100/13100),
  Playwright from the official image `mcr.microsoft.com/playwright:v1.66.0-noble` (Compose service
  `e2e`, same version as the package), full cleanup with a `trap`. New CI job `e2e` that uploads the
  HTML report when it fails. Decision and alternatives: ADR 0010.
- Found while building it: Chromium and Firefox in the Playwright container refuse to connect to
  the one-word host name `web` (Node and curl resolve it). The `web` service therefore has the extra
  network alias `web.pocket.test`; the tests use it.
- Not done: extension E2E (needs a headed Chromium with the built extension; context menu cannot
  be clicked anyway), mobile viewport tests.
- Verified: `make e2e` 18 passed in about 12 s of test time (33 s in total, warm cache) and left no
  containers or volumes behind. `make verify` green (277 backend tests, TS coverage limits, both extension builds, lint, format). The CI job itself has not run
  yet (unverified until the pull request is open).
- Next: humans check the CI job on the pull request; extension smoke test if wanted.

### 2026-12-13: End-to-end tests with Playwright (#15, M6)

- New workspace package `apps/e2e` (`@playwright/test` 1.66.0, approved by the humans) with 9
  tests, run in Chromium and Firefox (18 runs): login errors, login, session after reload, logout;
  list with badges; search, category and tag filters with reset; detail view with recipe; editing a
  recipe (Confirmed badge, survives a reload); Mealie JSON and CSV downloads with the recipe name.
- Pages are uploaded through the real `POST /api/items` (the extension cannot be driven by
  Playwright), the real background worker extracts them, every test uses its own random user.
- `make e2e` (`docker/e2e/run.sh`): throwaway Compose project `pocket-e2e` (ports 18100/13100),
  Playwright from the official image `mcr.microsoft.com/playwright:v1.66.0-noble` (Compose service
  `e2e`, same version as the package), full cleanup with a `trap`. New CI job `e2e` that uploads the
  HTML report when it fails. Decision and alternatives: ADR 0010.
- Found while building it: Chromium and Firefox in the Playwright container refuse to connect to
  the one-word host name `web` (Node and curl resolve it). The `web` service therefore has the extra
  network alias `web.pocket.test`; the tests use it.
- Not done: extension E2E (needs a headed Chromium with the built extension; context menu cannot
  be clicked anyway), mobile viewport tests.
- Verified: `make e2e` 18 passed in about 12 s of test time (33 s in total, warm cache) and left no
  containers or volumes behind. `make verify` green (277 backend tests, TS coverage limits, both extension builds, lint, format). The CI job itself has not run
  yet (unverified until the pull request is open).
- Next: humans check the CI job on the pull request; extension smoke test if wanted.

### 2026-12-13: test phase of M2–M5 in real browsers (#5, #11)

- Who: `Tsunamie1337` tested; Claude Code turned the findings into issues.
- Setup: home server updated to `main` after PR #49; extension rebuilt and reloaded in Chromium and
  Firefox (Firefox had still run an old build; the "Sync" settings section was missing until the
  reload).
- Passed: Keycloak login in Firefox without adding its origin (#41, closes #5; the first failure
  was a wrong password, not Pocket); automatic sync after saving, offline save, setting off;
  background extraction (fast sync, "Extracting…", backfill of items synced before extraction,
  "Try again"); YouTube/Instagram entries get a red "No recipe" with a reason or an AI recipe;
  edit, protection of an edited recipe against re-upload, "Extract again" with confirmation, a
  hand-written recipe for a failed page, tags and note; Mealie JSON and CSV downloads (checked
  the files: valid schema.org Recipe, CSV quoted correctly, umlauts intact); phone width and PWA
  install on a real phone (#11).
- Findings turned into issues: full badges belong in the list, not the detail view (#50); low
  contrast, action buttons hard to see, export only in the list (#51).
- Not tested: "Send to Mealie" against a real instance (teammate).

### 2026-12-13: Status badge moves from the detail view to the list (#50)

- Why: feedback from the humans' test phase. The list is where the user scans all items, but it
  only showed red / blue / grey; yellow "Incomplete recipe", green "Confirmed" / "Complete" and the
  source label were only in the detail view. Team decision: badge in the list, none in the detail view.
- Backend: every `ItemResponse` (so `GET /api/items`) gets three additive fields:
  `recipeSource` (`script` / `llm` / `manual`), `recipeProblems` (`no_steps`, `no_ingredients`,
  `missing_amounts`) and `extractionError` (only for `failed`). They are computed from the stored
  `extraction_data` by `backend/app/extraction/summary.py`, so the list never loads recipes. The
  amount heuristic (`has_amount`: a digit or a unicode fraction) is the same rule as `hasAmount` in
  `apps/web/src/itemFormat.ts`; both are tested with the same example lines. Contract snapshot
  refreshed (`make contract-update`); old clients ignore the new fields.
- Web: new `ExtractionBadge.tsx` used by `ItemList.tsx` (red "No recipe" + truncated reason with the
  full text in a tooltip, yellow "Incomplete recipe" + what is missing, blue, grey, green
  "Confirmed" / "Complete", source label). Top right of the card; on phones (<= 480 px) it moves
  above the title so it cannot collide with the export buttons. `ItemDetail.tsx` lost its badge and
  shows the failure reason as plain text; "Try again", "Check again", edit, extract again and the
  exports are unchanged. The web `recipeProblems` helper is no longer used by a view (the backend
  computes the codes) but stays, tested, as the mirror of the heuristic.
- Verified: `make verify` and `make build-all` green (pytest 298, coverage 96.8 %; Vitest, ESLint,
  `tsc`, Prettier, Ruff). **Not verified:** the layout in a real browser, at phone width, and on the
  server with real data.
- Next: the humans check the badges per state, at phone width, and the detail view without badge.

### 2026-12-08: Mealie and CSV export of a recipe (M5)

- New ADR 0007 (numbered 0005 on the branch; renumbered when merging `hse/main`).
  One extracted recipe can be exported as **schema.org/Recipe JSON** (Mealie's importer
  accepts it via `POST /api/recipes/create/html-or-json`) and as **CSV with one row per recipe**.
  Both downloads are owner-only; an item without a successful extraction answers 409.
- New **manual Mealie push**: `POST /api/items/{id}/export/mealie` sends the same JSON to the
  configured Mealie and returns its slug. Download, CSV and push are buttons on every extracted
  recipe in the web app list ("Mealie JSON", "CSV", "Send to Mealie").
- Configuration: `POCKET_MEALIE_URL` + `POCKET_MEALIE_TOKEN`, both empty by default. One without the
  other is refused at startup; the token is a secret and lives only in `.env`. `httpx` moved from
  dev-only to a runtime dependency (it was already installed and locked; no new package).
- Files: `backend/app/exporters/{mealie,mealie_client,recipe_csv}.py`, `backend/app/api/items.py`,
  `backend/app/config.py`, `packages/shared/src/api.ts`,
  `apps/web/src/{pocketApi.ts,download.ts,ItemList.tsx}`, tests in
  `backend/tests/{test_exporters,test_items,test_config}.py`, `packages/shared/src/api.test.ts`,
  `apps/web/src/App.test.tsx`.
- Verified (before the merge): pytest, Ruff, Prettier, ESLint, `tsc`, Vitest and builds green on a
  temporary toolchain. **Not verified:** the real Mealie import (no instance); the HTTP client is
  tested with `httpx.MockTransport`.
- Verified after merging `hse/main`: `make contract-update` and `make verify` green (backend 277
  tests, coverage 96.7 %; Vitest shared 65, web 108, extension 205; Chrome and Firefox builds).
- Next: M4 recipe view for a better export placement; whole-item CSV; optional bulk export.
- Merge with `hse/main` (background extraction #43, recipe editing #10, badges #42): the export
  code now uses main's `_owned_item` helper; `_recipe_for_export` accepts status `ok` and `done`, so
  an edited recipe can be exported (new test); the export buttons show for both statuses; the export
  endpoint tests run the extraction worker after the upload (`run_worker`), because the upload no
  longer extracts.

### 2026-12-08: edit recipes, tags and note (#10)

- Why: extraction is often imperfect; M4 needs edits that later extractions do not overwrite. Design
  agreed in the issue; reasoning in ADR 0009. Builds on #43 (branch `feat/43-background-extraction`).
- Backend: `PUT /api/items/{id}/recipe` stores the edited `Recipe` (validated by the model and
  `clean_manual_recipe`), sets status `done` and `source` `manual`. `PATCH /api/items/{id}` edits tags and
  note (and sets `updated_at`, so an older upload cannot overwrite it). Both owner only. No migration.
- Protection of "done": `_copy_payload` keeps recipe and status on a newer upload; the worker only takes
  "pending" and writes only if still pending; `POST /extract` answers 409 unless `?discard_edit=true`.
- Web: "Edit" form (`ItemEditor.tsx`), "Confirmed" green badge, inline question before discarding an
  edit, hand-written recipe for a failed page. `apiErrorMessage` now names the field of a 422 list.
- Verified: `make verify` green (backend 96.6 % coverage, Vitest for shared and web). New tests in
  `backend/tests/test_edit.py` and `apps/web/src/ItemEditor.test.tsx`.
- Not verified: the form and the badge in a real browser (Chrome, Firefox, phone width); the pull
  request lists the manual steps.
- Next: merge #43 first, then this; expect conflicts with the export branch in `items.py`, `api.ts`
  and the contract file.

### 2026-12-08: extraction in the background (#43)

- Why: `POST /api/items` ran the extraction itself, so every LLM fallback blocked the upload (syncing
  15 pages took minutes); a failed LLM request was never retried; pages synced before extraction
  existed were never extracted. Architecture change, approved by the humans; see ADR 0008.
- Upload: stores the page with `extraction_status = "pending"` and answers at once (categories without
  a plugin: `not_applicable` directly). No extraction code runs in the request any more.
- Worker (`backend/app/extraction/worker.py`): a daemon thread started by the app's lifespan. It polls
  the database, takes the oldest due pending item and runs `run_extraction`. The queue is the database,
  so a restart loses nothing (the reason against FastAPI `BackgroundTasks`). The result is written with
  a conditional UPDATE (same `updated_at`, still pending): if the user synced a newer version meanwhile,
  the stale result is dropped and the new version is extracted next.
- Retries: a provider error is now a `RetryableExtractionError` and sets `retryable` on the outcome. Up
  to 3 attempts in total, delay 30 s then 60 s, state in two new nullable columns (migration 0004,
  additive). "No recipe" and invalid answers are final.
- Backfill: items with status NULL are queued once when the worker starts. New endpoint
  `POST /api/items/{id}/extract` (owner only, 404 otherwise) queues one item again.
- Settings: `POCKET_EXTRACTION_WORKER_ENABLED`, `POCKET_EXTRACTION_POLL_SECONDS`,
  `POCKET_EXTRACTION_RETRY_BASE_SECONDS` (new lines for `.env.example` are in the pull request).
- API contract: new status value `pending`, new endpoint; `api-contract.json`, `api.ts` and its tests
  updated. Web app: blue "Extracting…" badge in list and detail, "Check again" while pending and a
  "Try again" button for failed items.
- Depends on PR #45 (#42, status badge): this branch starts from that branch.
- Verified: `make verify` green (backend 220 tests, coverage 96 %; shared and web tests green). Tests use
  a fake provider and call `process_pending_once` directly; one test runs the real thread with a short
  bounded wait. Not verified: behaviour on the real server and in a real browser (open manual checks).

### 2026-12-08: extraction status badge in the web app (#42)

- Why: in a test with 15 pages, 6 extractions failed and the web app showed nothing about it.
- Detail view: badge top right of the header. Red "No recipe" with the API's `error` text, yellow
  "Incomplete recipe" with a list (no instructions, no ingredients, some ingredients without an
  amount), grey "Not extracted yet" with a hint (status null), subtle green "Complete". A small
  label says "Extracted by AI" (source `llm`) or "From page data" (source `script`).
- List view: red "No recipe" for `failed`, grey "Not extracted yet" for null, nothing otherwise.
- The amount heuristic is `hasAmount()` in `itemFormat.ts`: a digit or a unicode fraction counts as
  an amount. "A pinch of salt" is therefore reported as missing; accepted as a heuristic.
- Web app only; no API or contract change. Badges are text, so they do not rely on colour.
- Verified: `make verify` green (web 77 tests, coverage limits met). Not verified: the look in a real
  browser and at phone width (open manual check).

### 2026-12-08: four features by parallel agents, M2 documentation (#4)

- Four Sonnet agents, each in its own worktree through the `/task` loop: #34 logout fix, #9 recipe
  detail view in the web app, #8 server-side search, filters and sorting (built on #9), #7 LLM
  fallback for extraction. Each ran `make verify` and the reviewer subagent. #34, #9 and #8 were
  pushed, approved and merged (PRs #35–#37); #7 has not been pushed yet.
- Logout: `disconnect()` now forgets the login locally first and notifies the server in the
  background with a 5 s timeout.
- #8 filters on the server (`q`, `category`, `tag`, `sort`, plus `GET /api/items/facets`) so paging
  and totals stay correct; case folding is ASCII only, like SQLite's `lower()`.
- Wrote ADR 0006 (accounts, login providers, sync) and brought `docs/ARCHITECTURE.md` (components,
  API table, key decisions) and `docs/PROGRESS.md` up to date.
- Checked for overlap with the teammate's export work: nothing of it is on GitHub yet (no branch, no
  PR, issue #12 unassigned). The risk is in `packages/shared/src/api.ts`, `api-contract.json` and
  `backend/app/api/items.py`; exports belong in `backend/app/exporters/`.
- Not verified: web detail view and filters in a real browser.

### 2026-12-01: three features by parallel agents; red main after merging

- Three Sonnet agents worked in parallel, each in its own Git worktree, through the `/task` loop:
  #3 web login and list (PR #28), #6 recipe extraction from JSON-LD (PR #29), #20 popup tag filter
  and sorting (PR #30). Each ran `make verify` and the reviewer subagent; the humans pushed (agents
  may not yet push from this machine), tested all three together on a local test branch with the
  test Keycloak, approved and merged.
- Manual checks passed: recipe extracted from a Chefkoch recipe page (`@graph` with `Recipe`);
  magazine articles without recipe JSON-LD correctly "failed"; web login with Keycloak, reload keeps
  the login, phone width; tag filter, click-to-filter and sorting in Chromium and Firefox.
- **CI on `main` went red after the merges** (#31): #29 added the required field `extractionStatus`
  to `SyncedItem`, the web test helper from #28 did not set it. Each pull request was green against
  the old `main`; only the combination broke. Fixed in #31. Lesson: when another pull request
  touching shared types was merged, merge `main` into the next branch and let CI run again before
  merging it.
- First task delegated to GLM 5.3 (`/delegate`, #21 category management): good structure and
  comments; two weak tests and missing accessibility details, found by the reviewer subagent and
  fixed by GLM in a follow-up. GLM could not commit, because a local command-rewriting hook changes
  `git commit` so the permission rule no longer matches; the coordinator committed.
- Found in testing: logging out of the extension hangs when the server is unreachable (it waits for
  the server before forgetting the login locally). Not fixed yet.

### 2026-12-01: agent harness (hooks, reviewer, commands, CI) and issues as the plan

- Goal: the task loop and quality rules of `AGENTS.md` should be enforced, not only written down
  (grading criterion "Harness Engineering"). Decision and trade-offs: ADR 0003.
- Hooks in `.claude/settings.json`: every edited file is formatted at once (about 1 s); before the
  agent may finish, Prettier, ESLint, `tsc`, Vitest, Ruff and pytest run for the changed areas, and
  red checks send it back once. The check covers everything the branch changed against `main`, so
  it also works after the agent committed.
- Reviewer subagent (read-only, Sonnet) and the commands `/task`, `/review`, `/devlog`. The
  reviewer's first run, on the harness itself, found real problems that were then fixed: a
  misleading formatter error while Docker is down, unsafe quoting of file paths, an over-stated loop
  guard, invisible warnings, GNU-only shell commands, quoted paths with spaces. Its second run found
  that the check hook and the reviewer only looked at uncommitted work (useless once agents commit)
  and that the deny rules were easy to get around (`git push hse x --force`, `git push -u hse
main`, …). Fixed with the branch base and a guard hook.
- Decided with the team (chat, 2026-12-01): **humans approve and merge, agents do the rest.**
  Agents create branches, commit, push branches to the course repository and open pull requests;
  they never approve, merge, push to `main`, force-push or rewrite pushed history. This replaces
  the original rule that agents never commit or push (`AGENTS.md` §3 rule 1, §7a). Enforced by the
  guard hook `.claude/hooks/guard-git.sh` (PreToolUse, reads the whole command) and deny rules; the
  guard is strict on purpose and also blocks commands that merely mention such a push.
- `make harness-test`: 30 cases (format hook, check hook, guard hook).
- The check hook caught two original prompts that were copied without formatting; they are now
  kept word for word and excluded from Prettier.
- `docs/prompts/` (original prompts), `docs/HARNESS.md` (how it works, reflection with real cases).
- CI (approved by the team in chat): coverage limits and a new job running
  `make integration-test`; CI runs on pull requests and on pushes to `main`. `make verify` now
  uses the same coverage limits. Current coverage (lines / functions): backend 96 % (limit 90 %),
  shared 98 % / 96 % (limits 95 / 90), extension 93 % / 96 % (90 / 85), web 100 % / 100 % (90 / 85).
  Locally green; not yet run on GitHub.
- Decided: GitHub Issues in the course repository are the plan, the repository is the log
  (`AGENTS.md` §7a). For a task the team gives, the agent creates the issue itself; new ideas are
  drafted first and created after the team's OK. Issue #1 is this harness.

### 2026-11-29: sync tested in the browser

- Chromium (Keycloak user) and Firefox (local account) against the home server: pages synced, an
  edited page became "Changed" and was uploaded again, the offline case showed a clear message and
  kept the change. The server held 3 and 2 pages for the two users, no duplicates, each user only
  their own.
- Firefox's red "!" came from a protected page (Firefox blocks extensions there, as Chrome does on
  chrome:// pages); the error message now names those page types.
- Long-term check passed: after more than 30 idle minutes the extension was still connected and
  synced (offline token).
- Decided: automatic sync will be built; `AGENTS.md` §6 must be changed first (backlog entry).

### 2026-11-27: Keycloak logged the extension out after 30 idle minutes

- Browser test: in Chromium the connection was gone after a while. Cause: a normal Keycloak refresh
  token dies with Keycloak's session after 30 idle minutes; the next sync then failed to renew the
  token and logged out (and reset the sync states), as designed for a refused refresh.
- Fix: the extension asks for `offline_access`. The offline refresh token lasts until logout (30 days
  idle by default) and is revoked on logout via the revocation endpoint. The test realm's demo user
  now has the default roles, which include `offline_access`.
- Verified against the test Keycloak: offline token issued (30 days), revoked on logout, refused
  afterwards. 147 extension tests, 13 realm tests.
- Open: Firefox showed a red "!" badge when saving and 0 pages; cause not found yet (console output
  requested).

### 2026-11-27: sync saved pages (M2 tasks 7+8)

- "Sync now" in the popup sends a message to the background worker, which uploads every page that
  is not synced yet, one by one (`apps/extension/lib/sync.ts`). Each successful page is marked
  `synced` at once, so a stopped sync loses nothing. Only one sync runs at a time.
- Rules: an edited synced page becomes `pending`; a page edited during its upload stays unsynced;
  a refused page (4xx) is marked `error` and the others continue; offline or 5xx stops the run;
  401 logs out; logout resets every page to `local`. Cards show the state, the delete dialog warns
  that a synced page stays on the server.
- A test found that two changes within one millisecond got the same `updatedAt`, so a page edited
  during its upload could be marked synced. `updatedAt` now always increases (`nextUpdatedAt`).
- Verified: 146 extension tests (27 new for sync, sync state and popup). Not verified yet: a sync
  in a real browser against the home server.
- Backlog: automatic sync, deleting synced pages on the server.

### 2026-11-27: first real extension login (Chromium, home server, Keycloak)

- After adding the Chrome extension origin under "Web origins" of the server's Keycloak client, the
  extension logged in through Keycloak against the home server: "Connected as silas".
- Password login with a local account in Firefox against the home server: works, including
  logout (saved pages stay). The account was created directly in the backend container, because
  registration is closed on the server.
- Deferred on purpose: the Keycloak login in Firefox (its random `moz-extension://` origin must
  first be added to "Web origins").

### 2026-11-27: Keycloak refused the extension's token request

- First real test on the home server: the Keycloak window worked, but the code exchange failed.
  Cause: the browser sends the extension's origin with the token request, and Keycloak answers
  `403 Invalid origin` for an origin missing from the client's "Web origins". The earlier replay
  script sent no origin, so it missed this.
- Both realms now allow `chrome-extension://loefomnnakopgagmmkoejlmcaekccedf`; verified against the
  test Keycloak (that origin gets a token, another one still 403). Firefox origins are random per
  install, so the settings page shows the origin to add, and a 403 now says exactly that.
- The home server's realm needs the Chrome origin (and each Firefox origin) added by hand.

### 2026-11-27: login failed on the laptop: the machine miscomputes Argon2

- The manual test of task 6 failed with "Wrong username or password" for the correct password.
  Cause: on this one laptop, Argon2 gives different results for identical input (up to 19 of 100
  runs, on the host and in Docker, at times even single-threaded); a fresh hash failed its own check
  42 of 100 times, and a tool crashed with a segmentation fault the same day. The stored hash of the
  test user was therefore wrong from the start. The home server passed the same check (500 of 500).
- Conclusion: an unstable machine (memory or CPU, or the kernel 7.3.x), not a code bug. No code
  change; the extension login is tested against the home server or another machine instead.
- Added a show/hide ("eye") button to the password field of the settings page, with a test.

### 2026-11-27: extension connects to a server (M2 task 6)

- Settings page (`entrypoints/options/`, opens in a tab) and a status line in the popup. The user
  enters the server address; the browser asks for access to exactly that address
  (`optional_host_permissions`), then the page shows the login the server offers.
- Password login (local accounts and LDAP) stores the Pocket token. Keycloak login runs with PKCE
  through `identity.launchWebAuthFlow`; the access token is renewed shortly before expiry, and a
  refused refresh removes the connection. Logout ends the session at the server or Keycloak (best
  effort) and never touches saved pages.
- Chrome gets a fixed public `key`, so the extension ID and its Keycloak redirect address are equal
  on every machine. Both realm files allow the Chrome and Firefox redirect addresses.
- Verified: 117 extension tests (44 new for connection and Keycloak, 11 for the pages), realm tests,
  built manifests of both browsers, and a replay of the extension's Keycloak flow against the real
  test Keycloak: both redirect addresses accepted, a foreign one refused, wrong PKCE verifier
  refused, token exchange and refresh work, backend accepts the token, refresh refused after logout.
- Not verified: a login in a real Chromium or Firefox (manual smoke test in the README), and the
  Firefox redirect address, which is computed from the add-on ID and not yet seen in Firefox.

### 2026-11-16: LDAP login, contract, integration and coverage tests

- **LDAP** as an alternative to Keycloak, chosen with `POCKET_AUTH_PROVIDER` (`keycloak` is the
  default and falls back to local accounts until it is configured). The backend searches the user
  with a service account and checks the password with a bind (`backend/app/ldap.py`), then issues
  the same token as a local login. In LDAP mode local accounts and registration are off.
  `/api/auth/config` now names the provider. New dependency `ldap3`; test server GLAuth as Compose
  profile `ldap`.
- **Security finding from the integration test:** GLAuth treats an escaped `*` in a search filter
  as a wildcard, so the login name `*` with the demo password logged in. Our escaping was correct,
  but we now also reject login names containing `* ( ) \` or NUL before any search.
- **Contract test:** `make contract-update` writes `packages/shared/src/api-contract.json` from the
  backend's OpenAPI; pytest checks it against the backend, Vitest against the TypeScript types.
- **Integration test:** `make integration-test` runs the real stack twice (Keycloak, then LDAP) in
  the throwaway project `pocket-it` and removes it afterwards: 12 tests.
- **Coverage** (new dev dependencies `pytest-cov`, `@vitest/coverage-v8`): backend 95 % to 96 %,
  web app 71 % to 95 % (statements), shared 98 %, extension 94 % unchanged. Added tests for the
  web app's error and retry paths, the SQLite folder helper, the LLM provider interface and LDAP
  attribute handling, plus a missing `cleanup()` in the web test setup.
- **Open risk:** on the laptop, Argon2 password checks sometimes returned "mismatch" for the
  correct password and hash: up to 10 % of checks for a while, later 0 of 3,000 and about 1 in 12
  full test runs. Hashing itself was deterministic (1,200 identical results), the same versions
  passed in fresh containers, and the code path is unchanged since 2026-11-11. Likely a problem of
  this machine (new kernel 7.3.4 since the reboot; unrelated segfaults in the kernel log), not of
  the code. Not resolved. The home server passed the same check: 500 of 500 password checks ok.
- Verified: `make verify`, `make integration-test`, `make coverage`, `make backend-coverage`.

### 2026-11-16: Graphify skill and a stricter agent workflow

- Installed the Graphify skill into `.claude/skills/graphify` (version 0.9.111) so both of us and
  the agent can query a local knowledge graph of the code. The graph (`graphify-out/`) is
  git-ignored and rebuilt with `graphify update .`; building it needs no LLM.
- The installer also added hooks on every read/search and a section in `CLAUDE.md` that makes the
  graph mandatory. We removed both on purpose: the graph is an aid, documented in `AGENTS.md` §9.
- `AGENTS.md`: a fixed task loop (plan, implement, verify, review, record), two new hard rules
  (test credentials stay local; say what could not be checked), accounts and tooling in the tech
  stack, Keycloak and server commands.
- Verified: graph built (1049 nodes), `graphify explain/path/query` answered, `make format-check`
  and `make lint`.

### 2026-11-14: first deployment on the home server

- Followed `docs/DEPLOYMENT.md` on the Debian server: cloned the repository, created `.env` from the
  template with generated passwords, created the `proxy-pocket` network, installed the nginx
  template, started the stack.
- Verified on the server through nginx and its certificate: `/api/health` ok, `/api/auth/config`
  shows the Keycloak issuer, Keycloak reports the same issuer.
- Requests to the public address hang inside the home network (router without NAT loopback), so the
  check used `curl --resolve`; added that hint to the guide. Access from outside is not checked yet.

### 2026-11-14: live checks of Keycloak and the server setup

- After a reboot Docker networking worked again, so the open checks of the two entries below ran.
- Test Keycloak: a token for `demo` from the real Keycloak 26.8.2 was accepted by the backend
  (`/api/auth/me` returned the user, created on first use); a tampered token got 401.
- Server setup in a throwaway project: no container published a port; Keycloak started in
  production mode with PostgreSQL; called with forwarded headers it reported the public issuer;
  the backend fetched the signing keys over the internal network; the imported client had the
  redirect address from `POCKET_PUBLIC_URL`, PKCE `S256`, no password grant; the realm had no users.
- Still open: the real server, its nginx and certificate, and a login in a browser.

### 2026-11-14: server deployment files

- Goal: run Pocket and Keycloak on the team's home server, where an nginx container already serves
  other apps over HTTPS through one Docker network per app and a wildcard certificate.
- Added `docker-compose.server.yml` (no published ports, shared proxy network) and
  `docker-compose.server-keycloak.yml` (production mode, PostgreSQL, required passwords), a server
  realm without demo user or password grant, an nginx template, an `.env` template and
  `docs/DEPLOYMENT.md`.
- Two override files instead of one, so a missing Keycloak password stops the start, while a server
  without Keycloak needs no dummy values.
- Verified: `docker compose config` for the merged files (ports removed, empty password rejected),
  realm tests in pytest.
- Not verified: anything on a real server, Keycloak's production mode, and whether Keycloak replaces
  `${POCKET_PUBLIC_URL}` in the realm file during import.

### 2026-11-14: Keycloak connection and test container (M2 task 5)

- Decision: Keycloak stays optional. Pocket can be connected to an existing Keycloak, and Compose
  gets a test Keycloak (profile `keycloak`, version 26.8.2) that only starts on request.
- Added the test realm `docker/keycloak/pocket-realm.json` (public client `project-pocket` with PKCE,
  user `demo`), passed the account and Keycloak settings through `docker-compose.yml`, and documented
  both ways in the README.
- Verified: realm checks in `backend/tests/test_keycloak_realm.py`, 76 pytest tests, Ruff.
- Not verified yet: Prettier and the live login with the test Keycloak. Docker could not create
  networks because the running kernel (7.2.14) no longer matches the installed modules (7.3.4); a
  reboot fixes that.
- The extension's redirect addresses are not in the realm yet; they follow in task 6.

### 2026-11-11: shared API types, development log (M2 task 4)

- Added `packages/shared/src/api.ts` (import as `@project-pocket/shared/api`): endpoint paths, request
  and response types, runtime guards for server responses, `toSyncPayload()` and
  `apiErrorMessage()`. The extension and the web app will both use it from task 6 on.
- Separate entry point because `api.ts` builds on the main module; re-exporting it there would create
  a circular import.
- Added this log and the rule to keep it to `AGENTS.md`, plus a `Co-authored-by` rule for
  pair-programmed commits.
- Verified: `make format-check`, `make lint`, `make typecheck`, `make test`.

### 2026-11-11: Playwright MCP server added and removed

- Added a browser MCP server (Playwright in Docker) so the agent could test the popup. It worked, but
  the team did not like the workflow and removed it again in the same session. Testing the extension
  stays manual (README, "Smoke test").

### 2026-11-11: backend for accounts and sync (M2 tasks 1–3)

- Plan agreed: local accounts by default, Keycloak (OpenID Connect) optional by configuration, with
  its own Compose container for development. New dependencies `argon2-cffi` and `pyjwt[crypto]`.
- Built tables + migration `0002`, local login with hashed passwords and tokens, Keycloak token
  check, `POST/GET /api/items` with per-user isolation and "newest edit wins".
- Verified: 72 pytest tests, `alembic check`, `make verify`, and the Docker image in a throwaway
  stack (register, login, upload, list).
- The course grading rubric was added as `docs/Bewertungsschema.ods`.
- Not possible here: editing `.env.example` (blocked for the agent); the new settings are documented
  in `backend/app/config.py`.

### 2026-11-04: audit of the first two prompts, setup, roadmap

- Checked the scaffold and M1 against the original prompts: almost complete.
- Fixed the `make backend-dev` target and formatted the push rules (they failed the Prettier check).
- Completed the roadmap with acceptance criteria and a "Later" section, and documented installing
  and smoke-testing the extension.
- Manual smoke test of M1 passed in Chromium and Firefox; M1 marked done.

### 2026-10-30: course repository and push rules

- Merged the course repository and documented the two-remote workflow (`zz_pushrules.md`).

### 2026-10-22: scaffold and M1 (by `Xenoreaper`)

- Monorepo scaffold (extension, web app, backend, Docker, CI, docs) and M1, local-first saving in the
  extension, built from the prompts in the course material.
