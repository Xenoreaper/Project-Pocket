# Project Pocket

> Everything important from any page, in one pocket.

Project Pocket is a self-hosted "save for later" app for web pages. A browser extension saves a
page into a local pocket, an optional sync sends it to your own server, and the backend extracts
structured data (recipes first) so you can browse, filter and export it.

**M1 (local-first saving) is implemented in the extension.** Right-click a page, choose
_Save to Pocket ▸ category_, and the page is stored in the browser. The popup lists, searches,
filters (category, tag), sorts, opens, edits and deletes saved pages. Sync, extraction and export are still planned; see
[`docs/PROGRESS.md`](docs/PROGRESS.md) for the roadmap.

## What is in the box

| Part                                 | Path                 | Status                                                                                 |
| ------------------------------------ | -------------------- | -------------------------------------------------------------------------------------- |
| Browser extension (Chrome + Firefox) | `apps/extension`     | M1: context-menu saving, local pocket, popup with search/filter/edit/delete            |
| Web app (PWA)                        | `apps/web`           | React + Vite: login (password or Keycloak) and the list of synced pages                |
| Shared TypeScript types              | `packages/shared`    | `SavedPage`, categories, snapshots and runtime guards                                  |
| Backend API                          | `backend`            | FastAPI health endpoint, SQLModel/Alembic wiring, empty extraction/LLM/export packages |
| Local stack                          | `docker-compose.yml` | Backend + web app + optional tooling container                                         |

How we work with the AI coding agent (hooks, reviewer, issues): [`docs/HARNESS.md`](docs/HARNESS.md).

More background: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md),
[ADR 0001 (tech stack)](docs/decisions/0001-tech-stack.md) and
[ADR 0002 (local-first storage)](docs/decisions/0002-local-first-storage.md).

## Prerequisites

- **Docker Desktop** (or Docker Engine + Compose v2) — the only required toolchain.
- **Git** and **Make** (Make is preinstalled on macOS; on Linux install `make`).
- For manually loading the extension: Chrome/Chromium or Firefox.

You do **not** need Node, pnpm, Python or uv on your machine. All commands run inside a Docker
container (`docker/tools/Dockerfile`), so every teammate and CI use the same versions. The
`node_modules/` and `backend/.venv/` folders that appear after installation contain Linux binaries
on purpose — use the Docker commands below instead of a native toolchain.

## Quick start

```bash
# 1. Local configuration (no secrets yet, safe defaults)
cp .env.example .env

# 2. Install JS dependencies and the Python virtualenv (inside Docker)
make install

# 3. Start backend + web app
docker compose up --build
```

Open:

- Web app: <http://localhost:3000>
- API docs: <http://localhost:8000/docs>
- Health check: <http://localhost:8000/api/health> → `{"status":"ok","version":"0.1.0"}`

The web app shows the login form and "Backend is healthy — version 0.1.0". Stop the stack with `Ctrl+C` or
`docker compose down` (the SQLite volume is kept).

## Everyday commands

All commands are wrappers around the Docker tools image. Run `make help` for the full list.

| Command                             | What it does                                               |
| ----------------------------------- | ---------------------------------------------------------- |
| `make install`                      | `pnpm install` + `uv sync` inside Docker                   |
| `make lint`                         | ESLint for all TypeScript packages                         |
| `make format` / `make format-check` | Prettier write / check                                     |
| `make typecheck`                    | `tsc --noEmit` for shared, extension and web               |
| `make test`                         | Vitest for shared, extension and web                       |
| `make backend-lint`                 | Ruff check + format check                                  |
| `make backend-test`                 | pytest                                                     |
| `make build`                        | Extension (Chrome) + web app production build              |
| `make build-firefox`                | Extension (Firefox) production build                       |
| `make build-all`                    | Extension (Chrome + Firefox) + web app production build    |
| `make verify`                       | The complete Definition of Done locally                    |
| `make up` / `make down`             | Start / stop backend + web app                             |
| `make backend-dev`                  | Backend with auto-reload on <http://localhost:8000>        |
| `make dev-web`                      | Vite dev server with hot reload on <http://localhost:5173> |

Raw form if you prefer it:

```bash
docker compose run --rm -T tools pnpm -r test
docker compose run --rm -T tools sh -c "cd backend && uv run pytest"
```

## Load the extension

Build both browser targets first:

```bash
make build-all          # Chrome + Firefox extension, plus the web app
```

The outputs are `apps/extension/.output/chrome-mv3` and `apps/extension/.output/firefox-mv3`.
Run `make build` for Chrome only or `make build-firefox` for Firefox only.

`.output` starts with a dot, so file dialogs often hide it. Press `Ctrl+H` to show hidden files, or
`Ctrl+L` to type the path directly. If the folder is missing, the build has not run yet: `make verify`
only reaches the build step after formatting, lint, type checks and tests have passed.

### Chrome / Chromium / Edge

This install stays across browser restarts.

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the folder `apps/extension/.output/chrome-mv3`.
4. Pin **Project Pocket** to the toolbar if it is hidden in the puzzle-piece menu.

If **Load unpacked** does nothing on Linux, the file dialog could not open. Either drag the
`chrome-mv3` folder onto `chrome://extensions` or start the browser with the extension loaded. The
second option lasts only for browser sessions started with this flag, and all Chromium windows must
be closed first:

```bash
chromium --load-extension="$PWD/apps/extension/.output/chrome-mv3"
```

The usual fix for the dialog is to install the `xdg-desktop-portal` package that matches your
desktop (for example `xdg-desktop-portal-kde`, `-gnome` or `-gtk`).

### Firefox (temporary, for development)

A temporary add-on works in every Firefox edition but disappears when Firefox closes.

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…**.
3. Select the file `apps/extension/.output/firefox-mv3/manifest.json`.

### Firefox (permanent install)

Regular Firefox only keeps signed add-ons. Without a signature, use Firefox Developer Edition:

1. Build the archive:
   ```bash
   docker compose run --rm -T tools pnpm --filter extension zip:firefox
   ```
2. Open `about:config` in Firefox Developer Edition and set `xpinstall.signatures.required` to
   `false`.
3. Open `about:addons`, click the gear icon and choose **Install Add-on From File…**.
4. Select `apps/extension/.output/extension-0.1.0-firefox.zip`, not the `-sources.zip` file. The
   version in the file name follows the extension version.
5. Restart Firefox and check that **Project Pocket** is still listed.

### Update after a code change

An installed extension does not update itself. Rebuild it first (`make build` for Chrome,
`make build-firefox` for Firefox), then:

- Chrome/Chromium: click **Reload** on the extension card in `chrome://extensions`.
- Temporary Firefox add-on: click **Reload** in `about:debugging`.
- Permanent Firefox install: repeat the permanent install steps with a new archive.

Saved pages live in the browser profile, and browsers normally delete them when an extension is
removed. Do not rely on a temporary install to keep real data.

### Smoke test

Run this list in both browsers before ticking off an extension feature. Unit tests replace the
browser APIs with fakes, so only this test proves that capturing a real page works. Use a real
recipe page, and keep Project Pocket pinned so the toolbar badge is visible.

1. Right-click the page and choose **Save to Pocket ▸ Recipes**. Expected: the badge shows `✓`.
2. Save the **same URL** again. Expected: the badge shows `↻` and the popup still has one card.
   Also save it once with a tracking suffix, e.g. `?utm_source=test`. Expected: still one card, and
   the saved URL has no `utm_source`.
3. Save a different page in **DIY Projects**, then use the search box and category chips in the
   popup. Expected: the list follows the search and filter. Give two pages a tag (step 5), then
   pick it in the **Tag** select, or click a tag on a card. Expected: only pages with that tag
   (any capitalisation) remain, combined with the category and search. Switch **Sort by** between
   newest, oldest and title. Expected: the order changes; **All tags** clears the tag filter.
4. Click a card title. Expected: the page opens in a new tab.
5. Change the card's category, then click **Edit** to add comma-separated tags and a note. Close and
   reopen the popup. Expected: the changes are still there.
6. Add a custom category at the bottom of the popup, then right-click a page. Expected: the new
   category is in the **Save to Pocket** submenu. Rename it (**Rename**) — expected: the menu and
   the chips show the new name and the pages keep their category. Delete it (**Delete**) and move
   its pages to another category — expected: the menu no longer lists it.
7. Click **Delete** on a card and confirm. Expected: the card is gone.
8. Try to save `chrome://settings` or `about:preferences`. Expected: the badge shows `!` and nothing
   is saved.

Step 8 is a browser security rule, not an extension bug: restricted pages (`chrome://…`, `about:…`,
browser stores, some PDF viewers) cannot be injected.

To check for errors, open the extension's console: the **service worker** link on the extension card
in `chrome://extensions`, or **Inspect** in `about:debugging` for Firefox.

### Smoke test for storage usage and repair

1. Open the extension's settings page. The "Storage" section shows the used size of the pocket,
   the number of pages and the largest pages. (Firefox shows an estimate marked "About".)
2. To test the repair, open the extension's console and run
   `browser.storage.local.set({"pocket:v1:page:broken": 1})` (in Chrome `chrome.storage.local`), then
   reopen the settings page: the record is listed as invalid.
3. Click "Download invalid records": a JSON file with the record is saved.
4. Click "Repair", then "Cancel": nothing is removed. Click "Repair" and "Yes, remove": the record
   disappears, saved pages and the server connection are unchanged.

### Connect the extension to a server

Optional; saving pages works without it. The popup shows **Local only. Connect to a server**, which
opens the settings page in a tab.

1. Enter the server address (for example `https://pocket.example.org` or `http://localhost:3000`)
   and click **Continue**. The browser asks for access to exactly this address; allow it.
2. Log in. The page shows what the server offers:
   - **Pocket account** or **Directory (LDAP) account**: username and password;
   - **Log in with Keycloak**: opens Keycloak's login in a window. The browser asks once more, for
     access to Keycloak's address.
3. The page and the popup show **Connected as …**. **Log out** forgets the connection; saved pages
   stay.

The extension has a fixed ID in both browsers, so its Keycloak redirect addresses are the same on
every machine. Both realm files already allow them; an existing Keycloak needs them added once
(`docs/DEPLOYMENT.md`, section 5):

```text
https://loefomnnakopgagmmkoejlmcaekccedf.chromiumapp.org/*
https://16f7612a23b0fe8d313f78edb934fa5cbd57700b.extensions.allizom.org/*
```

Keycloak also checks the origin of the token request. Firefox has a random origin per installation
(`moz-extension://<uuid>`), so both realm files set **Web origins** to `*` (ADR 0006, addendum).
The page also shows the browser's redirect address; if it differs from the list above, use the one
the page shows. A realm imported before this change, or your own Keycloak, still needs the origin
added by hand: the page names it when Keycloak refuses with "Invalid origin".

**Smoke test for the connection** (both browsers, local stack running):

1. Settings page → `http://localhost:3000` → **Continue** → allow access. Expected: a login form.
2. Log in with a local account. There is no sign-up page yet; create one with
   `curl -s http://localhost:8000/api/auth/register -H 'Content-Type: application/json' -d '{"username":"anna","password":"correct-horse-battery"}'`.
   Expected: **Connected as anna** on the page and in the popup.
3. **Log out**. Expected: the address form again; saved pages are still in the popup.
4. With the test Keycloak (`docker compose --profile keycloak up -d`, `.env` as in "Test Keycloak in
   Docker"): **Log in with Keycloak**, allow access, log in as `demo` / `pocket-demo`. Expected:
   **Connected as demo**.
5. With the test LDAP server (README, "Test LDAP server in Docker"): log in as `demo` /
   `pocket-demo`. Expected: **Connected as demo** with "LDAP".

### Sync saved pages

While connected, the popup shows how many pages wait for a sync and a **Sync now** button. Each card
shows its state: **Not synced**, **Changed** (edited since the last sync), **Synced** or
**Sync failed** (hover for the reason). The sync runs in the background, so you can close the popup.

**Smoke test for the sync** (both browsers, connected to a server):

1. Save two pages, open the popup. Expected: "2 pages to sync", both cards "Not synced".
2. Click **Sync now**. Expected: "Done: 2 synced.", both cards "Synced", "Everything is synced."
3. Add a tag to one page. Expected: that card shows "Changed", "1 page to sync"; sync again.
4. Check the server: `curl -s https://<server>/api/items -H "Authorization: Bearer <token>"`, or later
   in the web app. Expected: both pages with the new tag.
5. **Log out** in the settings. Expected: the cards no longer show a state; after logging in again
   they show "Not synced", and a sync uploads them again without creating duplicates.

**Automatic sync.** While connected, saved or changed pages are uploaded about 3 seconds later, and
every 15 minutes pending pages are retried (`alarms` permission). Switch it off on the settings page
("Sync automatically"; default on). Saving never waits for it; "Sync now" still works.

**Smoke test for automatic sync** (Chrome and Firefox, connected, web app open on the same server):

1. Save a page from the context menu. Expected: within a few seconds the card shows "Synced" and the
   page appears in the web app without clicking Sync; the popup says "Auto sync is on."
2. Save five pages quickly. Expected: all are synced shortly after the last one.
3. Settings: untick "Sync automatically", save a page. Expected: it stays "Not synced" until you click
   **Sync now**.
4. Tick it again, disconnect the network (or stop the server), save a page. Expected: the save
   works (badge check mark), the card stays "Not synced". Reconnect; within 15 minutes (or after the
   next save) it syncs. For a quick timer check in Chrome open the service worker console and run
   `chrome.alarms.get("pocket:auto-sync")`.
5. Log out. Expected: saving still works and nothing is uploaded.

**Smoke test for deleting synced pages** (both browsers, connected; ADR 0012):

1. Save a page and let it sync ("Synced"; it is in the web app). Click **Delete** on its card.
   Expected: the dialog says "It will also be deleted on the server at the next sync." Confirm.
   Expected: the card is gone; within a few seconds the page has disappeared from the web app (reload
   the list).
2. Disconnect the network (or stop the server), delete another synced page. Expected: the card is
   gone, the page is still in the web app. Reconnect and click **Sync now** (or wait up to
   15 minutes). Expected: "Done: 0 synced, 1 deleted on the server." and the page is gone in the web app.
3. Save a page (do not sync, e.g. while logged out or with auto sync off) and delete it. Expected: the
   dialog does not mention the server; nothing is sent.
4. Delete a synced page, save the same URL again at once, then sync. Expected: the page is in the
   web app exactly once.

**Quick save (keyboard shortcut).** Press **Alt+Shift+S** on any page to save it without opening the
right-click menu. It goes into the "Quick-save category" (settings page, default "Other") and gives
the same badge as the menu (check mark, update arrow, or "!"). The settings page shows the current
shortcut. Change it in Chrome at `chrome://extensions/shortcuts`, in Firefox via the gear menu on
`about:addons` then "Manage Extension Shortcuts".

**Smoke test for quick save** (Chrome and Firefox; build and reload the extension first, because the
manifest changed):

1. Open a normal page, press Alt+Shift+S. Expected: badge check mark, the page is in the popup under
   "Other".
2. Open the settings page. Expected: "Quick-save category" shows Other and the shortcut Alt+Shift+S.
   Choose "Recipes", open another page, press the shortcut. Expected: it is saved under Recipes.
3. Press the shortcut on a protected page (`about:blank`, `chrome://extensions`, the add-on store).
   Expected: red "!" badge, nothing saved.
4. Change the shortcut in the browser's shortcut page. Expected: the new key works and the settings
   page shows it after reloading it.

### Side panel / sidebar

The popup has an "Open in side panel" button. It opens the same pocket in a persistent panel next
to the page (Chrome: side panel, needs Chrome 114+ and the new `sidePanel` permission; Firefox:
sidebar). Firefox also lists it under View > Sidebars; Chrome under the side panel menu.

**Smoke test for the side panel** (Chrome and Firefox; build and reload the extension first, because
the manifest changed):

1. Open the popup, click "Open in side panel". Expected: the popup closes and the pocket opens in a
   panel beside the page, with the full list, search and filters.
2. Click into the page. Expected: the panel stays open.
3. Save a page with the context menu. Expected: it appears in the open panel without reloading.
4. Edit a tag in the panel. Expected: the popup shows the change when reopened.
5. The panel has no "Open in side panel" button. Close it with its X button.

### Back up the pocket

Open the extension's settings page, section "Backup". **Export pocket (JSON)** downloads
`pocket-backup-<date>.json` with your pages, custom categories and settings (no login, no server
address). **Import pocket** reads such a file, shows a preview (pages, new categories, duplicates)
and only writes after you press "Import". Pages are matched by URL, the newer version wins, nothing
is deleted, and imported pages are uploaded at the next sync. The file contains the text of your
saved pages: keep it private. Format and rules: `docs/decisions/0014-pocket-json-backup.md`.

**Smoke test for the backup** (Chrome and Firefox; build and reload first):

1. Save two pages, then press "Export pocket (JSON)". Expected: a file is downloaded; it contains no
   token or server address.
2. Delete one page in the popup, choose the file under "Import pocket". Expected: preview "2 pages",
   1 duplicate; press "Import". Expected: the deleted page is back, the other one unchanged.
3. Choose a random text file. Expected: a red error, nothing changes.
4. While connected with automatic sync: import into an empty pocket. Expected: the pages show as
   unsynced and are uploaded shortly after.

### Extension development

WXT's `dev` mode wants to launch a browser, which is not possible from inside a container. The
workflow in this Docker-only setup is: edit code → `make build` (or `make build-firefox`) → click
**Reload** on the extension card in Chrome, or reload the temporary add-on in Firefox. Tests run
without a browser (`make test`).

## Backend development

```bash
make backend-dev        # uvicorn with --reload on port 8000
```

Useful inside the tools container:

```bash
# Create a migration after adding/changing SQLModel models
docker compose run --rm -T tools sh -c "cd backend && uv run alembic revision --autogenerate -m 'add pages'"

# Apply migrations
docker compose run --rm -T tools sh -c "cd backend && uv run alembic upgrade head"
```

The initial migration (`backend/alembic/versions/0001_initial.py`) is empty: there are no tables
yet, it only proves the pipeline works.

## Web app development

```bash
make dev-web            # http://localhost:5173, proxies /api to the backend
```

Start a backend first (`make backend-dev` or `docker compose up -d backend`). Vite proxies `/api`
to `http://host.docker.internal:8000`, so the browser only ever talks to one origin.

The production container serves the built files with nginx, which proxies `/api` to the `backend`
Compose service. The PWA service worker/manifest are generated by `vite-plugin-pwa`.

### Web app login and list

- **Password login** (local and LDAP accounts): the form calls `POST /api/auth/login`. The token
  is kept in `localStorage` so a reload keeps you logged in (trade-off documented in
  `apps/web/src/session.ts`). **Log out** forgets it and calls `POST /api/auth/logout`.
- **Sign-up** (local accounts): the button **Create account** appears on the login form only when
  `GET /api/auth/config` says `registrationEnabled` (so not with `POCKET_ALLOW_REGISTRATION=false`
  and not in LDAP mode). The form asks for username (3-64 characters: letters, digits, `.`, `_`,
  `-`), password (8-256 characters) and the password again; server errors (name taken, closed) are
  shown. After success you are logged in directly.
- **Keycloak** (button appears when `GET /api/auth/config` announces it): authorization code flow
  with PKCE and a full-page redirect. The redirect address is the web app's own origin and path,
  e.g. `http://localhost:3000/`, so the Keycloak client must allow it: the test realm lists
  `http://localhost:3000/*` and `http://localhost:5173/*`, the server realm
  `${POCKET_PUBLIC_URL}/*`; `webOrigins: ["*"]` covers the token request. The web app asks for
  `offline_access` and renews the access token with the refresh token shortly before it expires;
  logout revokes the refresh token.
- **List**: `GET /api/items`, 20 per page with Previous/Next. An expired or refused token leads
  back to the login.
- **Search, filters, sorting**: a bar above the list with a search box (title, URL, note, tags;
  press Enter), a category select, a tag select (case-insensitive) and the sort order (newest,
  oldest, title A-Z). All combine; changing one starts again at page 1; "Reset filters" clears
  them. They are sent to the server (`q`, `category`, `tag`, `sort`), so paging and the total
  count stay correct. The selects are filled from `GET /api/items/facets`. Going to a detail view
  and back keeps the filters.
- **Delete (web)**: "Delete" in the detail view asks first (in the page, not a browser dialog), then
  removes the page from the server with `DELETE /api/items/{id}` and returns to the list. The
  extension keeps its own copy and may upload the page again if it changes there (ADR 0012).
- **Detail view**: "Details" on a card opens the item: title, link to the source (http/https only),
  site, category, tags, note, saved date and the extracted recipe from
  `GET /api/items/{id}/recipe` (ingredients, numbered steps, times such as `PT1H30M` shown as
  "1 h 30 min", image). Without a recipe it says "No recipe data found on this page". "Back to the
  list" returns to the same list page.
- **Editing**: "Edit" opens a form for the recipe (name, description, image address, yield, times in
  minutes, ingredients one per line, steps one per line, a line starting with `# ` starts a section),
  the tags (comma separated) and the note. Saving the recipe marks it "Confirmed" (green badge,
  status `done`): a newer sync of the page, the background worker and "extract again" no longer
  replace it. "Extract again from the page" asks first and then discards your edit. A page without a
  recipe can get one written by hand with the same form.
- **Recipe actions** (only for an item that has a recipe: extracted or edited by you): **Mealie JSON** downloads the
  schema.org/Recipe document, **CSV** downloads one spreadsheet row, **Send to Mealie** posts the
  recipe to the Mealie instance configured on the server and shows its new slug. See
  "Mealie export (optional)" below.
- **Shopping list**: tick **Shopping list** on two or more recipe cards (the selection also
  survives paging), then press **Shopping list (n)**. The panel shows the merged ingredients, each
  with the recipes it came from: amounts with the same ingredient and unit are added up (g and kg,
  ml and l are combined), everything the app does not understand ("Salz", "ca. 200 g Mehl",
  "2-3 EL Öl") stays as its own line. **Download as Markdown** saves a `- [ ] 650 g Mehl`
  checklist, **Copy** puts the same text on the clipboard. Pages without a recipe are skipped and
  named. Lines of the same ingredient in different units ("1 TL Salz", "1 Prise Salz", "1 tsp
  salt") are listed directly under each other as one group (marked with a bar in the panel, set
  off by blank lines in the Markdown file); nothing is converted or added across units.
  API: `POST /api/shopping-list` (`?format=markdown`); rules in ADR 0011.

Manual check (needs a real Keycloak): `docker compose --profile keycloak up -d --build`, open
<http://localhost:3000>, click "Log in with Keycloak", log in as the demo user, see the list, log
out. Only the redirect back to the app and the token request cannot be exercised by unit tests.

## Configuration

Copy `.env.example` to `.env`; Docker Compose reads it automatically.

| Variable                     | Default                                       | Meaning                                                                          |
| ---------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------- |
| `POCKET_ENVIRONMENT`         | `development`                                 | Environment label (logging/display).                                             |
| `POCKET_CORS_ORIGINS`        | `http://localhost:5173,http://localhost:3000` | Origins allowed to call the API directly.                                        |
| `WEB_PORT`                   | `3000`                                        | Host port of the web container.                                                  |
| `BACKEND_PORT`               | `8000`                                        | Host port of the backend container.                                              |
| `POCKET_ALLOW_REGISTRATION`  | `true`                                        | Allow new local accounts; set `false` on a public server.                        |
| `POCKET_TOKEN_LIFETIME_DAYS` | `30`                                          | Days until a local login expires.                                                |
| `POCKET_OIDC_ISSUER`         | empty                                         | Keycloak realm URL; empty means local accounts only.                             |
| `POCKET_OIDC_CLIENT_ID`      | empty                                         | Keycloak client of Pocket; set together with the issuer.                         |
| `POCKET_OIDC_JWKS_URL`       | empty                                         | Only if the backend reaches Keycloak under another address.                      |
| `POCKET_LLM_PROVIDER`        | empty                                         | `openai-compatible` turns on the LLM fallback ([below](#llm-fallback-optional)). |
| `POCKET_LLM_BASE_URL`        | empty                                         | API root, e.g. `https://api.openai.com/v1`.                                      |
| `POCKET_LLM_MODEL`           | empty                                         | Model name the host knows.                                                       |
| `POCKET_LLM_API_KEY`         | empty                                         | **Secret**, only in `.env`; empty for hosts without a key.                       |
| `POCKET_LLM_TIMEOUT_SECONDS` | `60`                                          | Seconds to wait for the LLM host.                                                |
| `POCKET_MEALIE_URL`          | empty                                         | Mealie instance root; empty disables "Send to Mealie".                           |
| `POCKET_MEALIE_TOKEN`        | empty                                         | **SECRET** Mealie API token; set together with the URL.                          |
| `KEYCLOAK_PORT`              | `8080`                                        | Host port of the optional test Keycloak.                                         |
| `KEYCLOAK_ADMIN_PASSWORD`    | `admin`                                       | Admin password of the optional test Keycloak.                                    |

The backend loads settings via `pydantic-settings` with the `POCKET_` prefix
(`backend/app/config.py`). `POCKET_DATABASE_URL` is set to an absolute path inside the container by
`docker-compose.yml`; locally the default is `sqlite:///./data/pocket.db`.

**Secrets:** `POCKET_MEALIE_TOKEN` and `POCKET_LLM_API_KEY` are real secrets: put them only in `.env`
(git-ignored), never in the repository, and only as placeholders in `.env.example`. The test
Keycloak's passwords are public test values, so never expose that container to a network.

## LLM fallback (optional)

Recipes are read from the page's schema.org data first. If a page in the category `recipes` has
none, Pocket can ask an LLM to read the recipe from the page text. It is **off by default**.

**Privacy:** when it is on, the text of such pages (at most 20 000 characters) is sent to the host in
`POCKET_LLM_BASE_URL`. Only use a host you trust with the pages you save.

Any host with an OpenAI-compatible `chat/completions` API works (OpenAI, Ollama, the university's
GWDG endpoint). In `.env`:

    POCKET_LLM_PROVIDER=openai-compatible
    POCKET_LLM_BASE_URL=https://llm.example.org/v1
    POCKET_LLM_MODEL=<model name>
    POCKET_LLM_API_KEY=<secret>

The answer must pass the same validation as script-extracted recipes; otherwise the item is stored
as `failed` with a reason. Recipes from the LLM carry `"source": "llm"`. A half-finished setup
(provider without URL or model) stops the backend at startup.

### Extraction runs in the background

Uploading a page only stores it; the item shows "Extracting…" (status `pending`) until a worker
thread inside the backend has read it. A slow LLM therefore never blocks the sync. The queue is the
database, so a restart of the server loses nothing, and pages synced before extraction existed are
queued at startup. If the LLM request itself fails (timeout, network), the worker tries again twice
(after 30 s and after 60 s); "no recipe" is final. In the web app, a failed item has a "Try again"
button (`POST /api/items/{id}/extract`). Optional settings in `.env`:

    POCKET_EXTRACTION_WORKER_ENABLED=true     # false: pages stay pending (debugging only)
    POCKET_EXTRACTION_POLL_SECONDS=2          # how often the worker looks for new pages
    POCKET_EXTRACTION_RETRY_BASE_SECONDS=30   # delay before the first retry; doubles each time

## Mealie export (optional)

Pocket can export one extracted recipe in two ways, both without any Mealie configuration:

- **Mealie JSON** (`GET /api/items/{id}/export/mealie`): a schema.org/Recipe document. Mealie's
  "Import recipe" paste field (`POST /api/recipes/create/html-or-json`) accepts it.
- **CSV** (`GET /api/items/{id}/export/csv`): one row per recipe for a spreadsheet.

To enable the **Send to Mealie** button, set both values in `.env` and restart the backend:

```bash
# Instance root; /api is added automatically. Use http://host.docker.internal:9925 for Mealie on the host.
POCKET_MEALIE_URL=https://mealie.example.org
# SECRET: Mealie → user settings → API tokens.
POCKET_MEALIE_TOKEN=eyJ...
```

Setting only one of the two stops the backend at startup with a clear message. Without them the
button answers 503 "Mealie is not configured on this server." and the downloads keep working. The
push is always a manual click and never changes the stored recipe.

Manual check (needs a real Mealie): save a recipe page with the extension, sync it, log in to the web
app, click **Send to Mealie**, then open the recipe in Mealie. Also try **Mealie JSON** and **CSV**
and import the file into Mealie by hand. Unit tests cover the format and the HTTP client with a mock
transport; the real Mealie import cannot be exercised there.

## Keycloak login (optional)

Pocket works with its own local accounts. If you already run Keycloak, users can log in with it
instead; local accounts keep working next to it. Keycloak accounts and local accounts with the same
name stay separate on purpose.

### Connect an existing Keycloak

1. In your realm, create a client for Pocket:
   - **Client authentication:** off (a public client, because browsers cannot keep a secret).
   - **Standard flow:** on. **PKCE method:** `S256`.
   - **Valid redirect URIs and web origins:** the address of your Pocket web app, e.g.
     `https://pocket.example.org/*`. The extension's addresses follow with the extension login.
2. Set in `.env` and restart the stack:
   ```bash
   POCKET_OIDC_ISSUER=https://keycloak.example.org/realms/<your-realm>
   POCKET_OIDC_CLIENT_ID=<your-client-id>
   ```
3. Check: <http://localhost:8000/api/auth/config> now shows the issuer and client ID.

The issuer must match the `iss` value in Keycloak's tokens exactly, which is the realm URL as
browsers see it.

### Test Keycloak in Docker

For development and demos, Compose can start a Keycloak with a ready test realm
(`docker/keycloak/pocket-realm.json`): realm `pocket`, client `project-pocket`, user `demo` with
password `pocket-demo`.

1. Set in `.env`:
   ```bash
   POCKET_OIDC_ISSUER=http://localhost:8080/realms/pocket
   POCKET_OIDC_CLIENT_ID=project-pocket
   # The backend reaches Keycloak inside the Compose network, not via localhost.
   POCKET_OIDC_JWKS_URL=http://keycloak:8080/realms/pocket/protocol/openid-connect/certs
   ```
2. Start everything including Keycloak:
   ```bash
   docker compose --profile keycloak up -d --build
   ```
3. Get a token for `demo` and ask the backend who it belongs to. Keycloak needs about 30 seconds to
   start, so repeat the first command if it fails:
   ```bash
   TOKEN=$(curl -s http://localhost:8080/realms/pocket/protocol/openid-connect/token \
     -d grant_type=password -d client_id=project-pocket \
     -d username=demo -d password=pocket-demo | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')
   curl -s http://localhost:8000/api/auth/me -H "Authorization: Bearer $TOKEN"
   ```
   Expected: `{"id":"…","displayName":"demo"}`.

The admin console is at <http://localhost:8080/admin> (user `admin`, password `admin`). The test
realm allows the password grant used in step 3 only to make this check possible without a browser;
do not enable it on a production client. Keycloak's data is reset whenever the container is
recreated.

## LDAP login (optional)

Instead of Keycloak, Pocket can check logins against an LDAP directory (OpenLDAP, Active Directory,
…). Users then log in with the normal username and password form. The setting
`POCKET_AUTH_PROVIDER` chooses: `keycloak` (default) or `ldap`.

In LDAP mode:

- every login is checked against LDAP; local accounts and registration are switched off, so nobody
  can claim a name that also exists in the directory;
- a user is created in Pocket on the first successful login and recognised by the attribute in
  `POCKET_LDAP_ID_ATTRIBUTE` from then on;
- the password passes through the backend for the check. It is never stored or logged.

### Connect an existing directory

Set in `.env` and restart the stack:

```bash
POCKET_AUTH_PROVIDER=ldap
# Use ldaps:// (or ldap:// with POCKET_LDAP_START_TLS=true) outside a test setup.
POCKET_LDAP_URL=ldaps://ldap.example.org:636
POCKET_LDAP_USER_BASE_DN=ou=people,dc=example,dc=org
# Service account that may search for users; leave both empty for anonymous search.
POCKET_LDAP_BIND_DN=cn=pocket,ou=services,dc=example,dc=org
POCKET_LDAP_BIND_PASSWORD=<secret>
# Optional, with their defaults. Active Directory usually needs
# (sAMAccountName={username}) and objectGUID.
POCKET_LDAP_USER_FILTER=(uid={username})
POCKET_LDAP_ID_ATTRIBUTE=uid
POCKET_LDAP_DISPLAY_NAME_ATTRIBUTE=cn
```

**Secret:** `POCKET_LDAP_BIND_PASSWORD` is the service account's password. It belongs in `.env` only,
never in the repository. A read-only account that may only search the user subtree is enough.

Check: <http://localhost:8000/api/auth/config> shows `"provider":"ldap"`. A wrong setting stops the
backend at startup with a message that names the missing value.

### Test LDAP server in Docker

For development, Compose can start a small LDAP server (GLAuth) with the users from
`docker/ldap/config.cfg`: user `demo` with password `pocket-demo`, and a service account.

```bash
POCKET_AUTH_PROVIDER=ldap \
POCKET_LDAP_URL=ldap://ldap:3893 \
POCKET_LDAP_USER_BASE_DN=ou=people,dc=pocket,dc=test \
POCKET_LDAP_BIND_DN=cn=pocket-service,ou=services,dc=pocket,dc=test \
POCKET_LDAP_BIND_PASSWORD=pocket-service \
docker compose --profile ldap up -d --build

curl -s http://localhost:8000/api/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"demo","password":"pocket-demo"}'
```

Expected: a JSON answer with a `token`. The test server speaks unencrypted LDAP and its passwords are
public, so it must never run on a reachable server. `make integration-test` runs the same login
automatically (see "Tests").

## Docker

| File                         | Purpose                                                                   |
| ---------------------------- | ------------------------------------------------------------------------- |
| `docker/tools/Dockerfile`    | Dev toolchain: Node 24, pnpm 12, uv, Python 3.12 (not used in production) |
| `backend/Dockerfile`         | FastAPI image; runs `alembic upgrade head` then uvicorn                   |
| `apps/web/Dockerfile`        | Multi-stage: build with Node, serve static files with nginx               |
| `docker-compose.yml`         | Backend + web + optional `keycloak` and `tools` profiles                  |
| `docker/keycloak/`           | Test realm imported by the optional Keycloak container                    |
| `docker-compose.server*.yml` | Overrides for a server behind a reverse proxy, with optional Keycloak     |
| `docker/server/`             | Server realm, nginx template and `.env` template                          |

To run Pocket on your own server behind an existing nginx, follow
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

The SQLite database lives on the named volume `pocket-data` (mounted at `/app/data`). Removing the
volume deletes all data: `docker compose down -v`.

## Tests

| Layer                        | Tool                                    | Command                                     |
| ---------------------------- | --------------------------------------- | ------------------------------------------- |
| Shared package               | Vitest                                  | `make test` (runs all TS tests)             |
| Extension                    | Vitest + Testing Library                | `make test`                                 |
| Web start page               | Vitest + Testing Library                | `make test`                                 |
| Backend                      | pytest                                  | `make backend-test`                         |
| API contract                 | pytest + Vitest                         | part of `make test` and `make backend-test` |
| Real logins (Keycloak, LDAP) | pytest against a throwaway Docker stack | `make integration-test`                     |
| Web app in real browsers     | Playwright (Chromium + Firefox)         | `make e2e`                                  |
| Coverage                     | Vitest (v8) + pytest-cov                | `make coverage`, `make backend-coverage`    |

**Unit tests** never use the network: Keycloak tokens are signed with a test key, LDAP runs on
ldap3's in-memory mock server, and `fetch` is replaced with a fake.

**Contract test:** `packages/shared/src/api-contract.json` is a snapshot of the backend's endpoints
and fields. The backend fails if it no longer matches the API, the TypeScript side fails if the types
in `api.ts` no longer match it. After an intended API change, run `make contract-update` and then
adapt the TypeScript types until `make test` passes.

**Integration test:** `make integration-test` starts the stack under the project name `pocket-it`,
logs in with a real Keycloak and then with a real LDAP server, uploads a page and lists it, and
removes everything afterwards. It takes about two minutes and is not part of `make verify`.

**End-to-end test (Playwright):** `make e2e` starts the backend and web app under the project name
`pocket-e2e` (local accounts, no LLM provider, background worker on), runs the tests in
`apps/e2e/tests` in Chromium and Firefox from the official Playwright Docker image, and removes
everything afterwards (ADR 0010). The first run pulls the image (about 2 GB). It covers login and
logout, the list with its extraction badges, search and filters, the detail view, editing a
recipe, and the Mealie JSON and CSV downloads. Pages are uploaded with `POST /api/items`, like the
extension does; the browser extension itself is not tested end to end. Each test registers its own
random user. After a failure, open `apps/e2e/playwright-report/index.html` (screenshots and
traces); CI uploads the same folder as an artifact. When you upgrade `@playwright/test`, change the
image tag of the `e2e` service in `docker-compose.yml` to the same version. `make e2e` is not part
of `make verify`; run it when you change the web app, the API or the Docker files.

CI (`.github/workflows/ci.yml`) runs lint, format check, type check, tests and both extension
builds plus the web build on every push/PR, plus the backend, integration and end-to-end jobs.

## Troubleshooting

- **"Cannot connect to the Docker daemon"** → start Docker Desktop.
- **Port already in use** → change `WEB_PORT` / `BACKEND_PORT` in `.env`.
- **Install after switching host OS/arch** → delete `node_modules/` and `backend/.venv/`, then
  `make install` again (they contain Linux binaries).
- **Web app says it cannot reach the backend** → check `docker compose ps` and
  <http://localhost:8000/api/health>.

## License

MIT — see [`LICENSE`](LICENSE).
