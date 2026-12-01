# Prompt 2 — Kickoff (product vision + Milestone 1)

> Use this in a new session after the scaffold from Prompt 1 is reviewed and committed.

---

We are starting product development of **Project Pocket**. Read `AGENTS.md`, `docs/ARCHITECTURE.md`
and `docs/PROGRESS.md` first and follow `AGENTS.md` for the whole session.

## The product vision (for context — do not build all of this now)

Information like recipes, build instructions and song lyrics is scattered across websites, videos and
repos. Project Pocket collects it in one place — structured, sorted, exportable.

1. **Save (browser extension, Chrome + Firefox):** the user right-clicks on a page → context menu
   "Save to Pocket" → picks a category (Recipes, DIY Projects, Lyrics, Other, or a custom one) →
   the page is saved **locally** in the extension (JSON in `browser.storage.local`). Works offline,
   no account needed. The user can view their saved pages in the extension, sorted/filtered by
   category and tags, and delete or re-categorise them.
2. **Sync:** the user can link the extension to a self-hosted Project Pocket server (URL + account)
   and sync their saved pages to it.
3. **Extract (backend):** synced pages are processed automatically per category. Script-based
   extraction first (e.g. schema.org JSON-LD, `recipe-scrapers` for recipes) because it is free and
   fast; an LLM (swappable provider) only as fallback. Results are validated against a schema per
   project type.
4. **Browse (web app, PWA, multi-user):** each user sees their own saved pages and extracted items,
   can browse, search, filter by category/tags, and edit them.
5. **Export:** CSV export, import into Mealie (recipes) via its REST API; later shopping lists,
   bills of materials for DIY projects, lyrics analysis.

## Roadmap

Write this roadmap into `docs/PROGRESS.md` (refine wording, add acceptance criteria per milestone):

- **M1 — Save pages locally (extension only)** ← this session
- **M2 — Accounts + sync** extension → backend, web app lists synced pages
- **M3 — Recipe extraction** (script-based, LLM fallback behind provider interface, mocked in tests)
- **M4 — Browse & edit** recipes in the web app (mobile-friendly)
- **M5 — Export** CSV + Mealie
- **Later:** DIY/BOM, lyrics, video sources (yt-dlp/Whisper), GitHub repos, Capacitor mobile app

## Your task this session: Milestone 1

Goal: right-click → choose category → page saved locally → visible and manageable in the extension.
In **Chrome and Firefox**.

Scope:
- Context menu on pages with a submenu of categories ("Save to Pocket ▸ Recipes / DIY Projects / Lyrics / Other").
- Data model `SavedPage` in `packages/shared` (so the web app can reuse it in M2), at least:
  id, url, title, favicon, category, tags, note, savedAt, plus a content snapshot or the data needed
  later for extraction. **Think about what we need to store for M3** (e.g. schema.org JSON-LD
  from the page, cleaned HTML/text, size limits of `storage.local`, sync state) and propose options.
- Storage layer (small, tested module) on top of `browser.storage.local`; saving the same URL twice
  should not create silent duplicates — propose a behaviour.
- Extension UI (popup or side panel — recommend one): list of saved pages, filter by category,
  open, delete, change category, add tags.
- Default categories plus the option to add custom categories.
- Visual feedback after saving (badge or notification).
- Tests: storage layer and data model with Vitest (mock the browser APIs, e.g. WXT's fake browser),
  UI components where reasonable.

## How to work

1. **Plan first:** reply with a plan for M1 — tasks in order (each small enough for one reviewable
   commit), files you will create/change, the data model as a TypeScript type, decisions with your
   recommendation (snapshot strategy, duplicates, popup vs. side panel, required permissions and why),
   dependencies you want to add. **Wait for my OK.**
2. Then implement **task by task**. After each task: run tests/lint, then give a short report
   (what, why, proposed commit message) and continue with the next task unless something needs my decision.
3. At the end: update `docs/PROGRESS.md` and `docs/ARCHITECTURE.md`, add an ADR for the storage/data
   model decision, add ideas you had to the Backlog as GitHub issue drafts, and give the full
   Definition of Done report from `AGENTS.md` §8 — including how to load and try the extension in
   both Chrome and Firefox.

Remember: we have to understand and explain every line. Comment generously and explain browser-extension
concepts (manifest permissions, background script vs. popup, message passing, storage) where they appear.
