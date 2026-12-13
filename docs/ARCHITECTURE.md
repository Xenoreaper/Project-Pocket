# Architecture

> Status (2026-12-08): **M1 and M2 are built**: local saving, login (local, Keycloak, LDAP), sync,
> recipe extraction from JSON-LD with an optional LLM fallback, web app with list, detail view,
> filters, and the recipe export (Mealie JSON, CSV, manual push to Mealie). Solid boxes in the
> diagrams exist and run; dashed boxes are planned. This document is updated whenever components
> or data flows change.

Project Pocket has four cooperating parts:

1. **Browser extension** (WXT + React, Chrome + Firefox): local-first saving, works offline.
2. **Web app** (React + Vite PWA): browse, filter and export the synced pocket.
3. **Backend** (FastAPI + SQLModel + SQLite): source of truth for synced data and the API contract.
4. **Extraction pipeline** (script-based first, LLM fallback): turns saved pages into structured
   items (recipes first) and feeds exporters such as Mealie.

## Component diagram

```mermaid
flowchart LR
    subgraph Browser["Browser"]
        Ext["Browser extension<br/>WXT + React<br/>(built: M1 save + popup)"]
        Capture["Capture function<br/>scripting.executeScript<br/>(built: M1)"]
        Store[("browser.storage.local<br/>versioned JSON pocket<br/>(built: M1)")]
    end

    Web["Web app<br/>React + Vite PWA<br/>(built: login + synced list)"]

    subgraph Server["Self-hosted server (Docker Compose)"]
        Auth["Login providers<br/>local / Keycloak / LDAP<br/>(built)"]
        API["FastAPI backend<br/>(built: auth, items, recipes)"]
        Worker["Extraction worker<br/>(built, thread in the app,<br/>queue = DB status)"]
        DB[("SQLite<br/>SQLModel + Alembic<br/>(built: users, tokens, items)")]
        Extract["Extraction plugins<br/>recipe (built, JSON-LD) / DIY / lyrics<br/>(DIY, lyrics planned)"]
        LLM["LLM provider interface<br/>(built) + OpenAI-compatible<br/>provider (built, off by default)"]
        Export["Exporters<br/>recipe CSV + Mealie JSON<br/>+ shopping list<br/>(built, ADR 0007, 0011)"]
    end

    Mealie["Mealie instance<br/>(optional, manual push)"]

    Ext -->|"right-click save"| Capture
    Capture -->|"metadata + bounded snapshot"| Ext
    Ext -->|"upsert by normalised URL"| Store
    Ext -->|"login, Sync now (built)"| API
    Web -->|"login, list, detail, filters (built)"| API
    Web -->|"recipe export (built)"| API
    API --> Auth
    API --> DB
    API -->|"queue: status pending"| DB
    Worker -->|"polls pending items"| DB
    Worker --> Extract
    Extract -.->|"fallback only"| LLM
    API --> Export
    Export -->|"POST /api/recipes/create/html-or-json"| Mealie

    classDef built fill:#1f3d2b,stroke:#58d68d,color:#e8e8f0;
    classDef planned fill:#2a2a36,stroke:#9a9aae,stroke-dasharray:5 5,color:#e8e8f0;
    class Ext,Capture,Store,Web,Auth,API,DB,Extract,Worker,LLM,Export built;
    class Mealie planned;
```

Reading the diagram: the extension is useful without the server (local-first). Sync is optional and
runs only while connected (automatically after a save and every 15 minutes, or on "Sync now"). The backend never scrapes on behalf of the extension; extraction runs on the snapshot the
extension uploaded. Accounts, token handling and sync rules are explained in
[ADR 0006](decisions/0006-accounts-and-sync.md).

## Extension M1 flow (built)

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant BG as Background worker
    participant Menu as contextMenus
    participant Page as Active tab
    participant Local as storage.local
    participant Popup as Popup

    User->>BG: Right-click page → Save to Pocket ▸ Recipes
    Menu-->>BG: onClicked(menuItemId, tab)
    BG->>BG: Parse category from menu ID
    BG->>Page: scripting.executeScript(collectPageData)
    Note over Page: activeTab grants temporary access<br/>after the user's click
    Page-->>BG: title, metadata, JSON-LD, cleaned text, caps
    BG->>Local: Upsert pocket:v1:page:<uuid>
    BG-->>User: Toolbar badge ✓ / ↻ / !
    User->>Popup: Open toolbar popup
    Popup->>Local: Read pages + custom categories
    Local-->>Popup: SavedPage[]
    User->>Popup: Search / filter / edit / delete
    Popup->>Local: updatePage / deletePage
```

The capture function is injected on demand. There is no persistent content script: the extension
does not read pages until the user asks it to save one.

### Extension modules

| File                                     | Responsibility                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------- |
| `entrypoints/background.ts`              | Register menu/storage listeners, rebuild menu, dispatch menu clicks                |
| `lib/context-menu.ts`                    | Menu IDs, category parsing, parent/child menu construction                         |
| `lib/capture.ts`                         | Self-contained page collector, metadata/JSON-LD/text extraction, limits            |
| `lib/storage.ts`                         | Versioned CRUD, URL normalisation, duplicate upsert, categories, validation        |
| `lib/save-flow.ts`                       | Capture → save → badge workflow, testable through dependency injection             |
| `lib/quick-save.ts`                      | `quick-save` keyboard command → active tab + chosen category → save flow           |
| `entrypoints/popup/App.tsx`              | Load pages, search/filter, mutations, custom category form                         |
| `entrypoints/sidepanel/main.tsx`         | Side panel (Chrome) / sidebar (Firefox): the popup `App` in wide layout (ADR 0015) |
| `lib/side-panel.ts`                      | `openSidePanel()`: `sidebarAction.open()` or `sidePanel.open()`, feature-detected  |
| `entrypoints/popup/PageCard.tsx`         | One page card: open, recategorise, edit tags/note, delete                          |
| `entrypoints/popup/ConnectionStatus.tsx` | "Local only" or "Connected as …", link to the settings page                        |
| `entrypoints/options/OptionsApp.tsx`     | Settings page: server address, login (password or Keycloak), logout                |
| `lib/connection.ts`                      | Stored server connection, password login, token renewal, logout                    |
| `lib/keycloak.ts`                        | Keycloak login with PKCE via `identity.launchWebAuthFlow`, token refresh           |

### Permissions

| Permission                  | Why                                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `storage`                   | save and read the local pocket                                                         |
| `contextMenus`              | build "Save to Pocket ▸ category"                                                      |
| `activeTab`                 | temporary access to the page the user chose to save (menu click or the shortcut)       |
| `commands` (manifest key)   | the `quick-save` shortcut (suggested Alt+Shift+S); no install warning                  |
| `scripting`                 | inject the capture function after the context-menu click                               |
| `identity`                  | open Keycloak's login window and catch its redirect (M2)                               |
| `optional_host_permissions` | ask, when connecting, for access to exactly the server's (and Keycloak's) address (M2) |

No permanent host permissions, no `tabs`, no notifications. Firefox and Chrome both support these
APIs. The extension never uses `chrome.*` directly; WXT exposes the cross-browser `browser.*`
object. Chrome gets a fixed public `key` in its manifest, so the extension ID (and with it the
Keycloak redirect address) is the same on every machine.

### Server connection (M2, built)

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Opt as Settings page
    participant API as Pocket backend
    participant KC as Keycloak

    User->>Opt: Enter server address
    Opt->>User: Browser asks for access to this address
    Opt->>API: GET /api/auth/config
    API-->>Opt: provider + Keycloak issuer (if any)
    alt Password (local or LDAP)
        User->>Opt: Username + password
        Opt->>API: POST /api/auth/login
        API-->>Opt: Pocket token (pkt_…)
    else Keycloak
        Opt->>KC: identity.launchWebAuthFlow (PKCE)
        User->>KC: Logs in on Keycloak's page
        KC-->>Opt: Code → token exchange → access + refresh token
        Opt->>API: GET /api/auth/me (token accepted?)
    end
    Opt->>Opt: Store pocket:v1:connection
```

The connection lives under `pocket:v1:connection` in `browser.storage.local`. Passwords are never
stored. Keycloak access tokens are renewed with the refresh token shortly before they expire; if
Keycloak refuses the refresh, the connection is removed and the user logs in again.

### Web app login (M2, built)

The web app logs in like the extension, with these differences: Keycloak uses a full-page redirect
(authorization code + PKCE; the verifier waits in `sessionStorage`, the redirect address is the
app's own origin and path) instead of `launchWebAuthFlow`, and the session lives in `localStorage`.
Files in `apps/web/src`: `oidc.ts` (Keycloak), `pocketApi.ts` (API calls), `session.ts` (storage,
token renewal), `LoginView.tsx`, `ItemList.tsx`, `App.tsx` (switches views with React state).

### Sync (M2, built)

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Popup
    participant BG as Background worker
    participant Local as storage.local
    participant API as Pocket backend

    User->>Popup: Sync now
    Popup->>BG: runtime.sendMessage({type: "pocket:sync"})
    BG->>Local: Tombstones (synced pages the user deleted)
    loop one tombstone at a time
        BG->>API: DELETE /api/items/{serverId}
        API-->>BG: 204 (or 404 = already gone)
        BG->>Local: remove the tombstone
    end
    BG->>Local: Pages with sync ≠ synced
    loop one page at a time
        BG->>API: POST /api/items (bearer token, renewed if needed)
        API-->>BG: stored item (id, syncedAt)
        BG->>Local: sync = synced, only if updatedAt is unchanged
    end
    BG-->>Popup: summary (synced, failed, remaining, error)
```

| Situation                     | Behaviour                                                          |
| ----------------------------- | ------------------------------------------------------------------ |
| Page edited after a sync      | `sync` becomes `pending`; `updatedAt` always increases             |
| Page edited during its upload | stays unsynced and goes with the next sync                         |
| Server refuses one page (4xx) | that page becomes `error` with the reason; the others continue     |
| Offline or server fault (5xx) | sync stops; states stay unchanged; the next click continues        |
| Login no longer valid (401)   | connection removed; the user logs in again                         |
| Logout or expired login       | every page goes back to `local` (the next server has none of them) |
| Synced page deleted locally   | a tombstone is kept; the next sync sends `DELETE` (ADR 0012)       |
| DELETE answered 204 or 404    | tombstone removed (404 = already gone)                             |
| DELETE fails (offline, 5xx)   | tombstone kept; the sync stops and retries next time               |

The sync runs in the background worker so it continues when the popup closes. Only one run happens
at a time; a second click joins the running one.

## Local storage format (M1)

`browser.storage.local` holds one JSON record per key:

```text
pocket:v1:page:<uuid>       → SavedPage
pocket:v1:category:<uuid>   → CategoryDefinition (custom categories only)
pocket:v1:deleted:<uuid>    → DeletedPage: tombstone of a synced page the user deleted
                              (id, serverId, url, deletedAt); removed after the server's answer
```

Built-in categories (`recipes`, `diy`, `lyrics`, `other`) are part of the shared code. Custom IDs use
`custom:<uuid>`. The `v1` prefix allows a future migration without guessing which records are old.

A `SavedPage` contains:

| Field                                 | Meaning                                                           |
| ------------------------------------- | ----------------------------------------------------------------- |
| `id`, `url`, `title`                  | Identity and basic page metadata; `url` has no fragment           |
| `favicon`, `siteName`                 | Optional display metadata                                         |
| `description`, `canonicalUrl`, `lang` | Optional capture metadata used by M3                              |
| `category`                            | Built-in or `custom:<uuid>` ID                                    |
| `tags[]`, `note`                      | User-owned data, preserved across repeated saves                  |
| `savedAt`, `updatedAt`                | ISO-8601 UTC strings                                              |
| `snapshot`                            | Parsed JSON-LD + cleaned text + `capturedAt` + `truncated`        |
| `sync`                                | `local`, `pending`, `synced` or `error` (only `local` used in M1) |

Snapshots are bounded instead of storing full HTML:

- visible text: 40,000 characters;
- JSON-LD: 80,000 characters total;
- whole page record: 200,000 bytes.

Repeated saves are an **upsert by normalised URL** (fragment and known tracking
parameters removed, other query parameters kept; list in `lib/url.ts`). The page `id`,
`savedAt`, tags and note stay; category, title, metadata and snapshot refresh; `updatedAt` changes.
See [ADR 0002](decisions/0002-local-first-storage.md) for the reasoning and rejected alternatives.

## Main flow (built)

Saving, sync, background extraction (script first, optional LLM fallback), browsing, recipe editing
and the recipe export are built. The upload answers at once; a worker inside the backend extracts
afterwards (ADR 0008).

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Ext as Browser extension
    participant Local as browser.storage.local
    participant API as FastAPI backend
    participant DB as SQLite
    participant W as Extraction worker
    participant Ex as Extraction plugin
    participant LLM as LLM provider
    participant Export as Exporter
    participant Mealie as Mealie

    User->>Ext: Right-click page → choose category (e.g. Recipes)
    Ext->>Local: Upsert page + bounded snapshot (built M1)

    User->>Ext: Click "Sync"
    Ext->>API: POST /api/items (JSON)
    API->>DB: Upsert item for current user, extraction_status = pending
    API-->>Ext: Synced item at once (extraction status "pending")

    loop every few seconds, one item at a time
        W->>DB: Take the oldest due pending item
        W->>Ex: Extract structured data
        Ex->>Ex: schema.org JSON-LD / recipe-scrapers (cheap, deterministic)
        alt Script-based extraction failed
            Ex->>LLM: Send page text, ask for structured JSON
            LLM-->>Ex: Structured JSON (validated by Pydantic)
        end
        alt LLM request failed (timeout, network)
            W->>DB: Stay pending, retry later (3 attempts in total)
        else
            W->>DB: Save status ok / failed + validated Recipe, only if the item is unchanged
        end
    end

    User->>API: Browse, filter by category/tag
    API-->>User: Item list (served by PWA)

    User->>API: Export a recipe (Mealie JSON or CSV)
    API->>Export: Convert internal JSON (built)
    Export-->>User: File download
    User->>API: Send to Mealie
    API->>Export: Build schema.org JSON
    Export->>Mealie: POST /api/recipes/create/html-or-json
    Mealie-->>User: Recipe in Mealie
```

## Data model

The internal format stays JSON. Recipes follow [schema.org/Recipe] as closely as practical, so
script-based extraction and later LLM output can be validated against one model. M1 formalised the
local `SavedPage` in `packages/shared`. On the server, `saved_items` stores the synced page plus the
extraction result in three nullable columns (`extraction_status`, `extraction_data`,
`extraction_error`; migration 0003) and two retry columns (`extraction_attempts`,
`extraction_next_attempt_at`; migration 0004). `POST /api/items` only stores the page with status
`pending` (categories without a plugin get `not_applicable` at once). A worker thread started
with the app (`backend/app/extraction/worker.py`, ADR 0008) takes pending items one at a time and
extracts them through the plugin registry in `backend/app/extraction/` (ADR 0004); a failure is
stored, never raised. The queue is the database, so a restart loses nothing; items with status
NULL (synced before extraction existed) are queued once at startup. A failed LLM request is
retried (3 attempts in total, delay 30 s then 60 s); "no recipe" is final. If an item is edited
while it is being extracted, the stale result is dropped. The
recipe is served by its own endpoint so item lists stay small. The user can edit it
(`PUT /api/items/{id}/recipe`, ADR 0009): the edited recipe is stored in the same column with
status `done` and `source` `manual`, and is protected: a newer upload, the worker and
`POST .../extract` (409 without `?discard_edit=true`) leave it alone. `PATCH /api/items/{id}`
edits tags and note. When a recipes page has no JSON-LD
Recipe and `POCKET_LLM_PROVIDER` is set, `app/extraction/llm_recipe.py` asks the LLM (the page text
leaves the server) and validates the answer with the same `Recipe` model; `Recipe.source` is `script`,
`llm` or `manual`, stored inside `extraction_data` (no extra column). Invalid output is stored as `failed`.

| Field                               | Meaning                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `id`, `url`, `title`, `description` | Identity and basic page metadata                                                           |
| `category`                          | `recipes`, `diy`, `lyrics`, `other` or `custom:<uuid>`                                     |
| `tags[]`                            | Free-form labels, used for filtering                                                       |
| `note`                              | User's own note                                                                            |
| `savedAt`, `updatedAt`              | Timestamps (UTC ISO strings)                                                               |
| `snapshot`                          | Bounded JSON-LD + cleaned text captured from the page                                      |
| `recipe`                            | Server-side only: structured recipe (name, ingredients, steps, yield, times, image)        |
| `extractionStatus`                  | Server-side only: `pending`, `ok`, `failed`, `not_applicable` or `done`                    |
| `recipeSource`, `recipeProblems`    | List summary (#50): `script`/`llm`/`manual`; `no_steps`/`no_ingredients`/`missing_amounts` |
| `extractionError`                   | Short reason of a failed extraction (list badge); null otherwise                           |

CSV is an **export format only**, never the storage format.

## API

The backend owns the contract. FastAPI generates OpenAPI docs automatically at `/docs`.

| Endpoint                             | Status  | Purpose                                                                                                        |
| ------------------------------------ | ------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`                    | built   | Liveness + version, used by Docker/web app                                                                     |
| `GET /api/auth/config`               | built   | Login options of this server (provider, Keycloak issuer)                                                       |
| `POST /api/auth/register`            | built   | Create a local account (if registration is open)                                                               |
| `POST /api/auth/login`               | built   | Local or LDAP login, returns a `pkt_…` token                                                                   |
| `POST /api/auth/logout`              | built   | Revoke the local token                                                                                         |
| `GET /api/auth/me`                   | built   | The logged-in user (local, LDAP or Keycloak token)                                                             |
| `POST /api/items`                    | built   | Sync a saved item; queues extraction (status `pending`)                                                        |
| `GET /api/items`                     | built   | List the user's items: paged, `q`, `category`, `tag`, `sort`; each item carries the status-badge summary (#50) |
| `GET /api/items/facets`              | built   | Categories and tags in use (filter selects)                                                                    |
| `GET /api/items/{id}/recipe`         | built   | Extraction status + recipe (owner only)                                                                        |
| `POST /api/items/{id}/extract`       | built   | Queue extraction again (owner only; answers `pending`)                                                         |
| `PATCH /api/items/{id}`              | built   | Edit tags and note (owner only)                                                                                |
| `DELETE /api/items/{id}`             | built   | Delete one item, 204 (owner only; 404 otherwise; ADR 0012)                                                     |
| `PUT /api/items/{id}/recipe`         | built   | Save an edited recipe, status `done` (ADR 0009)                                                                |
| `GET /api/items/{id}/export/mealie`  | built   | Download schema.org/Recipe JSON (status `ok` or `done`)                                                        |
| `POST /api/items/{id}/export/mealie` | built   | Push a recipe to Mealie (ADR 0007)                                                                             |
| `GET /api/items/{id}/export/csv`     | built   | Download one recipe as CSV                                                                                     |
| `POST /api/shopping-list`            | built   | Merge ingredients of several recipes, `group` per line; `?format=markdown` (ADR 0011)                          |
| `GET /api/items/export.csv`          | planned | Export the whole item list as CSV                                                                              |

## Key design decisions

- **Local-first extension.** Saving a page must never depend on a server being reachable. Sync is
  separate and retryable.
- **Versioned per-record local storage.** One key per page avoids rewriting the whole pocket and
  makes corruption local to one record. Details in ADR 0002.
- **Upsert by normalised URL.** Repeated saves update instead of creating silent duplicates while
  preserving user tags/notes.
- **Bounded snapshots.** Parsed JSON-LD + cleaned text gives M3 useful input without storing full
  HTML or risking the storage quota.
- **Script-based extraction before LLM.** Deterministic parsers are cheap, testable and private;
  the LLM is only a fallback behind a provider interface (`backend/app/llm/base.py`). Tests mock it,
  never call a real API.
- **One internal JSON model, many exporters.** Mealie/CSV/PDF are adapters, so adding an export
  target never changes storage. The Mealie export is schema.org/Recipe JSON-LD, which Mealie's own
  importer accepts; the manual push is a separate, explicitly configured action (ADR 0007).
- **Login by configuration, never merged.** Local accounts by default; Keycloak or LDAP optional;
  users of different providers are never linked by name (ADR 0006).
- **Sync is optional and per page.** It starts after a save, on a 15-minute timer or by button. Each page is uploaded and marked synced on its own, the newest
  edit wins, a stopped sync loses nothing (ADR 0006).
- **Backend as the source of truth for synced data.** The web app and extension talk to it over a
  documented REST API; they do not share a database.
- **Same-origin API calls in production.** nginx proxies `/api` to FastAPI so the PWA needs no CORS
  and no hard-coded backend URL. CORS remains available for the extension.
- **Test layers.** Unit tests (Vitest, pytest) mock the network; `make integration-test` calls the
  real API with real Keycloak and LDAP; `make e2e` drives the built web app in Chromium and Firefox
  against the real backend and background worker (Playwright in Docker, ADR 0010).
- **Reproducible toolchain in Docker.** Node/pnpm/Python/uv live in `docker/tools`, so no local
  toolchain drift between the two team members and CI.

[schema.org/Recipe]: https://schema.org/Recipe
