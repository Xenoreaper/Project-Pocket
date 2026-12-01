# Prompt 1 — Scaffold

> Paste everything below the line into the agent, running inside the cloned mockup repo.
> Put AGENTS.md into the repo root first (or let the agent do it in step A1).

---

You are setting up the foundation of **Project Pocket**, a university team project (2 people).
This repository currently contains a small **mockup**. Your job in this session is to turn it into a
clean, working **project scaffold** — no product features yet.

**First, read `AGENTS.md` in the repo root completely and follow it for the whole session.**
(If it is missing, stop and tell me — I will add it.) Especially: never commit, comments are mandatory,
tests are mandatory, Chrome + Firefox, no secrets.

## Phase A — Analyse and plan (do NOT change files yet)

1. Explore the mockup repo thoroughly: structure, languages, frameworks, dependencies, what actually
   works, any UI ideas or data models worth keeping.
2. Compare it with the target architecture and layout in `AGENTS.md` (§4–§6).
3. Reply with:
   - **Inventory:** what exists in the mockup (short table: path → what it is → keep / move / rewrite / delete, with reason)
   - **Plan:** the target folder tree and the steps you will take
   - **Dependencies** you want to add per package (name + one-line reason) — I approve them all at once here
   - **Open questions** and anything in `AGENTS.md` that seems wrong or unclear
4. **Stop and wait for my OK.** Large changes to the mockup are allowed, but I want to see the plan first.

## Phase B — Build the scaffold (after my OK)

Build a monorepo where every part **runs, builds and has at least one passing test**, but contains
only "hello world"-level functionality:

1. **Monorepo:** pnpm workspaces root (`package.json`, `pnpm-workspace.yaml`), shared TS config,
   ESLint + Prettier config, `.editorconfig`, `.gitignore` (incl. `.env`, build outputs, `.output/`,
   `__pycache__`, `*.db`), `.env.example`.
2. **`apps/extension`** (WXT + React + TS):
   - builds for **Chrome and Firefox** (`build`, `build:firefox`, `dev`, `dev:firefox` scripts)
   - a minimal popup ("Project Pocket — hello") and an empty background script
   - one Vitest test
3. **`apps/web`** (React + Vite + TS, PWA via `vite-plugin-pwa`):
   - a minimal responsive start page that calls the backend health endpoint and shows the result
   - one Vitest test
4. **`packages/shared`:** a first shared type (e.g. `Category`) used by both extension and web app, with a test.
5. **`backend`** (FastAPI + SQLModel + SQLite + Alembic, `pyproject.toml`, Ruff, pytest):
   - `GET /api/health` returning status + version
   - app factory / settings loaded from environment (pydantic-settings), no hard-coded secrets
   - Alembic initialised (empty initial migration is fine)
   - empty but documented packages for the future: `extraction/` (plugin per project type),
     `llm/` (provider interface, no real provider yet), `exporters/`
   - pytest test for the health endpoint
6. **Docker:** `Dockerfile` for backend and web app, `docker-compose.yml` that runs both
   (SQLite file on a named volume), configured via `.env`.
7. **CI (GitHub Actions):** one workflow that installs everything and runs lint + type check + tests
   for TS and Python on push/PR. (No deployment.)
8. **Docs:**
   - `README.md`: what the project is, prerequisites, setup and run commands for every part, how to
     load the extension in Chrome and Firefox
   - `docs/ARCHITECTURE.md`: overview with **Mermaid diagrams** — (a) component diagram
     (extension ↔ backend ↔ web app ↔ LLM / Mealie), (b) sequence diagram of the planned main flow
     (right-click → save locally → sync → extract → browse → export). Mark what is planned vs. built.
   - `docs/PROGRESS.md`: milestones M0 (scaffold) … with status checkboxes, plus an empty *Backlog*
   - `docs/decisions/0001-tech-stack.md`: short ADR documenting the chosen stack and why
   - `CLAUDE.md` containing just `@AGENTS.md` (so Claude Code loads the same rules as opencode)
   - Update the **Commands** section of `AGENTS.md` so it matches the real scripts.
9. **Comment everything** per `AGENTS.md` §2 — including config files (vite, wxt, docker, CI, alembic),
   because we need to understand what each setting does.

## Phase C — Verify and report

1. Run, from a clean state: install, lint, type check, all tests, extension builds for **both** browsers,
   web build, `docker compose build`. Fix problems until everything is green.
2. Reply with the full **Definition of Done** report from `AGENTS.md` §8, plus:
   - the final folder tree (depth 3)
   - a "how this scaffold fits together" walkthrough for a newcomer
   - proposed commits — split into a few logical Conventional Commits
     (e.g. `chore: set up pnpm monorepo`, `feat(backend): add FastAPI skeleton with health endpoint`, …)

Do not start on product features (saving pages, sync, extraction). That is the next session.
