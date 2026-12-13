# AGENTS.md — Project Pocket

Instructions for AI coding agents (opencode, Claude Code, …) working in this repository.
Read this file completely before every task. If anything here conflicts with a user prompt, ask.

---

## 1. What this project is

**Project Pocket** — "everything important from any page, in one pocket".

A university project (course: *LLM-assisted software development*, Hochschule Esslingen) by a team of two.

- A **browser extension** (Chrome **and** Firefox) lets the user right-click any web page, pick a
  category (e.g. *Recipes*), and save it into their local "pocket" (JSON in extension storage).
- Saved pages can be **synced** to a self-hosted **backend + web app** (Docker container on a server).
  The web app is multi-user: every user sees only their own pocket.
- The backend **extracts structured data** from saved pages — **script-based first** (cheap, e.g.
  schema.org JSON-LD / `recipe-scrapers`), **LLM only as a fallback**.
- Extracted items can be browsed, filtered by category/tags and **exported** (CSV, Mealie, shopping lists, …).

First project type: **recipes → Mealie**. Later: DIY projects (bill of materials), lyrics.
The current roadmap and status live in [`docs/PROGRESS.md`](docs/PROGRESS.md).

## 2. The most important rule: we must understand the code

This is a learning project. Both team members must be able to explain **every line** in an exam.
Write code for a reader who knows basic programming but **not** this framework.

- **Comments are mandatory**, not optional:
  - Every file starts with a short header comment: what this file is for and how it fits into the system.
  - Every function, class, React component, API endpoint and test gets a docstring / JSDoc comment
    (purpose, parameters, return value, side effects).
  - Inline comments for anything non-obvious, and **always** for framework "magic": decorators,
    dependency injection, React hooks, manifest permissions, async/await flows, regexes, SQL/ORM queries,
    config keys.
  - Explain the **why**, not only the what. If you chose approach A over B, say why in one line.
- Prefer **simple, readable code** over clever code. No premature abstractions.
- After every task, give the humans a **walkthrough** in your reply (see §8).

## 3. Hard rules

1. **Humans approve and merge; agents do the rest (§7a).** You may create branches, commit, push
   feature branches to the course repository, open and update pull requests, and work with issues.
   You must **never**: approve a pull request, merge one, push to `main`, force-push, rebase or
   amend commits that are already pushed, or delete a branch. A guard hook
   (`.claude/hooks/guard-git.sh`) and deny rules in `.claude/settings.json` block these commands;
   never try to get around them.
2. **Ask before** adding/removing/upgrading a dependency, changing the architecture or repo layout,
   changing the database schema in a non-additive way, or touching CI. Explain the options and your
   recommendation, then wait.
3. **No secrets in the repo.** No API keys, tokens, passwords, real user data. Use `.env` (git-ignored)
   and keep `.env.example` up to date with placeholder values. **Warn us explicitly** whenever a secret
   must be set somewhere (which variable, where, why).
4. **Tests are mandatory.** Every feature and bug fix gets tests. Run the relevant test suites (and
   linters/type checks) **before** you hand the work back. Never hand back red tests without saying so
   loudly. Never delete or weaken a test just to make it pass.
5. **Chrome AND Firefox.** Never use Chrome-only APIs. Use WXT's cross-browser `browser.*` API and
   build/test for both targets.
6. **Stay in scope.** Do what the task asks. Post other ideas as issue drafts (§7a) instead of
   implementing them.
7. **Test credentials stay local.** `docker/keycloak/` and `docker/ldap/` hold demo users with public
   passwords. They are for local development only: never mount them in a server file, never weaken
   `docker-compose.server*.yml` (no published ports, passwords required with `${VAR:?…}`), and never
   put a real host name or address of our servers into the repo (use `example.org`).
8. **Say what you could not check.** You cannot click a browser's native context menu or run
   Firefox. Extension changes therefore need the manual smoke test (README, "Smoke test") by the
   humans: list its steps in your reply and do not mark the feature done before they confirm.
   The same applies to anything that only exists on a real server.

## 4. Tech stack

| Part | Tech |
|---|---|
| Monorepo | pnpm workspaces |
| Browser extension | WXT, TypeScript, React, Manifest V3, `browser.storage.local` (JSON) |
| Web app | React, Vite, TypeScript, PWA (mobile-friendly; later wrappable with Capacitor) |
| Shared TS code | `packages/shared` — shared types and helpers for extension + web app |
| Backend | Python, FastAPI, SQLModel, SQLite, Alembic (migrations) |
| Accounts | local accounts (Argon2id passwords, hashed login tokens); optional Keycloak login via OpenID Connect (PyJWT) or LDAP login (ldap3), chosen with `POCKET_AUTH_PROVIDER` |
| Extraction | schema.org JSON-LD parsing, `recipe-scrapers`, HTML parser; later yt-dlp/Whisper, GitHub API |
| LLM | behind a provider interface (swappable: Gemini / Anthropic / OpenAI / Ollama); fallback only |
| Export | CSV, Mealie REST API, later PDF / shopping lists |
| Tests | pytest (backend), Vitest (TS), Playwright (E2E, `make e2e`) |
| Lint/format | Ruff (Python), ESLint + Prettier (TS) |
| Ops | Docker Compose: local stack, optional test Keycloak, server overrides behind a reverse proxy |
| Agent tooling | Claude Code harness (`docs/HARNESS.md`): format and check hooks, reviewer subagent, `/task` `/review` `/devlog` commands; Graphify skill; GitHub Issues via `gh` |

## 5. Repository layout

```
apps/
  extension/        # WXT browser extension (Chrome + Firefox)
  web/              # React + Vite PWA (the "Pocket" web app)
  e2e/              # Playwright end-to-end tests of the web app (run with `make e2e`)
backend/            # FastAPI app, extraction, LLM providers, exporters
packages/
  shared/           # shared TypeScript types/helpers
docs/
  ARCHITECTURE.md   # architecture overview incl. Mermaid diagrams — keep up to date
  PROGRESS.md       # roadmap, milestones, status, backlog — keep up to date
  DEVLOG.md         # development log: current state + one entry per task — keep up to date
  DEPLOYMENT.md     # how to run the stack on a server behind a reverse proxy
  decisions/        # short architecture decision records (ADR), one file per decision
  Bewertungsschema.ods  # course grading rubric (reference only)
docker-compose.yml  # local stack; optional profiles: keycloak (test), tools
docker-compose.server.yml           # override: behind a reverse proxy, no published ports
docker-compose.server-keycloak.yml  # override: persistent Keycloak for a server
docker/tools/       # Docker-only dev toolchain (Node, pnpm, uv, Python)
docker/keycloak/    # local test realm (demo user; never for a server)
docker/ldap/        # local test LDAP users for GLAuth (never for a server)
docker/integration/ # runner for `make integration-test`
docker/e2e/         # runner for `make e2e` (Playwright tests live in apps/e2e)
backend/tests_integration/  # tests against a running stack (not part of `make verify`)
docker/server/      # server realm, nginx template, .env template
.env.example
.claude/settings.json  # hooks: format after every edit, checks before finishing (docs/HARNESS.md)
.claude/hooks/      # the hook scripts and their tests (`make harness-test`)
.claude/agents/     # reviewer subagent (read-only review against this file)
.claude/commands/   # /task, /review, /devlog
.claude/skills/     # agent skills shared by the team (Graphify); personal settings stay untracked
docs/HARNESS.md     # how the agent harness works, plus reflection on the agent's work
docs/prompts/       # the original phase prompts, word for word
AGENTS.md           # this file
CLAUDE.md           # imports AGENTS.md for Claude Code
```

If the actual layout differs from this, trust the code, then point out the mismatch so we can fix this file.

## 6. Architecture principles

- **Local first in the extension:** saving a page must work offline and without an account.
  Sync to the backend is optional: it runs only while an account is connected, starts by itself
  after a save and on a timer (setting "Sync automatically"), and never blocks or fails a save.
- **Backend is the source of truth** for synced data and for the API contract (OpenAPI).
- **Extraction = plugin per project type** (recipe, DIY, lyrics, …). Each plugin: tries script-based
  extraction first → LLM fallback → validates the result against a schema (Pydantic / JSON schema).
- **Internal format is JSON** (recipes modelled after schema.org/Recipe). CSV is an **export** format only.
- **LLM calls are never required for tests**: mock providers in tests, no network in unit tests.
- Keep the extension, web app and backend loosely coupled via a documented REST API.

## 7. Workflow & conventions

Every task follows the loop below and ends as a pull request (§7a). The humans test what you
cannot (§3 rule 8), review, approve and merge.

- **Language:** code, comments, docs, commit messages → **English**. You may answer the user in German
  if they write in German.
- **Conventional Commits:** `feat(extension): add context menu for saving pages`,
  `fix(backend): …`, `test(web): …`, `docs: …`, `chore: …`, `refactor: …`.
  Scopes: `extension`, `web`, `backend`, `shared`, `docs`, `ci`, `docker`.
- Small, focused changes are preferred. One logical change per commit.
- Every task follows the same loop (`/task` runs it). Do not skip a step; say so if one was
  impossible.
  1. **Plan.** Name the issue. Post a short plan: steps, files to touch, decisions with your
     recommendation, open questions. Wait for OK when the task is big or touches anything in §3
     rule 2.
  2. **Implement** step by step, each with its tests, on the task's branch (§7a). The format hook
     formats every edited file.
  3. **Verify.** Run `make verify`. If Docker, Keycloak, LDAP or the server files changed, also run
     `make integration-test` or start the affected stack in a throwaway Compose project (`-p`,
     removed afterwards).
  4. **Review.** Hand the change to the `reviewer` subagent (`/review`). Fix every "Must fix",
     decide on each "Should fix", and name both in the pull request. Also check for leftovers
     (temporary files, containers, images, volumes).
  5. **Record.** Update `docs/DEVLOG.md` (and `PROGRESS.md` / `ARCHITECTURE.md` / an ADR if
     affected).
  6. **Deliver.** Commit, push the branch, open the pull request (§7a), comment on the issue. The
     check hook runs the quality checks once more before you finish.
- If you are not allowed to edit a file (on some machines `.env.example` is blocked for agents),
  give the humans the exact lines to add instead of working around the block.
- Update `docs/PROGRESS.md` when a task changes the status of a milestone. Update `docs/ARCHITECTURE.md`
  when components or data flows change. Add an ADR in `docs/decisions/` for every significant decision.
- After every task, update `docs/DEVLOG.md`: rewrite "Current state" and add a log entry at the top
  (date, what was done and why, how it was verified, what is next). Facts only; mark anything
  unverified as such.
- Commits are made with the git identity of the human running the session. When both of us work on
  a task together, end the commit message with a `Co-authored-by: Name <email>` line for the
  partner (their GitHub noreply address).

## 7a. Git and GitHub workflow

**GitHub Issues are the plan; the repository is the log.** Planned work lives as issues in the
course repository `hse-classes/llm-ws26-bananenkrieger` (remote `hse`), grouped by milestones
M2–M6. `docs/DEVLOG.md` records what happened and why, `docs/PROGRESS.md` gives the milestone
overview and links the issues.

**Issues**

- Work only on a task that has an issue; create one for a task the humans gave you (title,
  description, acceptance criteria, labels, milestone).
- New ideas outside the current task are drafts first (§3 rule 6): post them and create the issue
  only after the humans' OK.
- Comment on the issue when a step is verified and when the pull request is open. Never close an
  issue by hand; the merged pull request closes it.

**Branches and pull requests**

- One branch per issue, from an up-to-date `main`: `<type>/<issue>-<short-name>`, e.g.
  `feat/12-web-login`. Types as in Conventional Commits.
- Push the branch to **both** remotes, `hse` (course repository, where the pull request lives) and
  `origin` (our private repository, which must hold all progress too). Run each push as its own
  command, never chained with `&&` or `;`: the guard hook reads the whole command line.
- Open a pull request against `main` in the course repository with `gh pr create`. Its
  description follows §8 (summary, walkthrough, how to try it, test results, open questions), lists
  the manual checks the humans must do, and ends with `Closes #<n>`.
- CI must be green. If `main` moved on, merge `main` into your branch (no rebase of pushed work).
- React to review comments with new commits on the same branch.
- The humans approve and merge. The author of a pull request cannot approve it on GitHub, so the
  partner who did not run the session approves. After the merge the humans update the mirror
  (`git pull hse main && git push origin main`, see `zz_pushrules.md`).

**Parallel work**

- Several agents may work at the same time, each on its own issue and branch in its own Git
  worktree: `git worktree add ../pocket-<issue> -b <branch> main`. Never two agents in one worktree.
- Unit tests and builds are independent per worktree. Only one running stack or
  `make integration-test` at a time per machine: they use fixed ports and a fixed project name.
- Do not touch files of another open task; if two tasks need the same file, say so in both pull
  requests.

## 8. Definition of Done (check before opening the pull request)

- [ ] Feature works as requested, in **Chrome and Firefox** (if extension-related)
- [ ] Tests written and **passing**; linters and type checks clean (show the commands you ran)
- [ ] Every new/changed file is commented as described in §2
- [ ] No secrets added; `.env.example` updated if new config was introduced (and you warned us)
- [ ] `docs/PROGRESS.md` / `docs/ARCHITECTURE.md` updated if affected; `docs/DEVLOG.md` always
- [ ] Reviewer subagent run; its "Must fix" points are fixed
- [ ] Branch pushed, pull request open with `Closes #<n>`, CI green
- [ ] The pull request description (and your reply, with its link) contains:
  1. **Summary** — what changed and why (3–6 bullets)
  2. **Walkthrough** — the key files in reading order, explaining how the pieces connect
  3. **How to try it** — exact commands / clicks, including the manual checks for the humans
  4. **Test results** — commands run and outcome
  5. **Open questions / risks**

## 9. Commands

> Keep this section accurate. Update it whenever scripts change.
>
> **No local Node/Python toolchain is required.** Everything runs inside the `tools` Docker
> service (`docker/tools/Dockerfile`), wrapped by the Makefile targets below. Run `make install`
> once after cloning; then use the targets. `make help` lists all of them.

```bash
# ── One-time setup ───────────────────────────────────────────────────────────
cp .env.example .env              # local configuration (no secrets yet)
make install                      # pnpm install + uv sync, inside Docker

# ── Quality checks (TypeScript) ───────────────────────────────────────────────
make lint                         # ESLint (all TS packages)
make format                       # Prettier write
make format-check                 # Prettier check (CI)
make typecheck                    # tsc --noEmit (shared, extension, web)
make test                         # Vitest (shared, extension, web); `make verify` adds coverage limits

# ── Builds ────────────────────────────────────────────────────────────────────
make build                        # extension (Chrome) + web app
make build-firefox                # extension (Firefox)
make build-all                    # extension (Chrome + Firefox) + web app

# ── Backend ───────────────────────────────────────────────────────────────────
make backend-lint                 # Ruff check + format check
make backend-test                 # pytest
make backend-dev                  # uvicorn --reload on http://localhost:8000
make dev-web                      # Vite dev server on http://localhost:5173

# ── Deeper checks (run them when your change touches their area) ──────────────
make coverage                     # Vitest with coverage per TS package
make backend-coverage             # pytest with coverage and untested lines
make contract-update              # after an intended API change: refresh the contract
make integration-test             # throwaway stack: real Keycloak and LDAP logins (~2 min)
make e2e                          # throwaway stack + Playwright in Chromium and Firefox (~1 min)
make harness-test                 # tests of the agent hooks in .claude/hooks

# ── Run the stack ─────────────────────────────────────────────────────────────
docker compose up --build         # backend + web app
docker compose down               # stop (SQLite volume is kept)
docker compose --profile keycloak up -d --build   # plus the test Keycloak (README, "Keycloak login")
docker compose --profile ldap up -d --build       # plus the test LDAP server (README, "LDAP login")

# ── Server files (docs/DEPLOYMENT.md) ─────────────────────────────────────────
# Check the merged server configuration without starting anything:
docker compose -f docker-compose.yml -f docker-compose.server.yml \
  -f docker-compose.server-keycloak.yml --profile keycloak config -q

# ── Everything at once (Definition of Done) ───────────────────────────────────
make verify
```

Git and GitHub (§7a):

```bash
gh issue list -R hse-classes/llm-ws26-bananenkrieger            # open issues
git switch main && git pull hse main                            # start from an up-to-date main
git worktree add ../pocket-12 -b feat/12-web-login main         # own worktree per parallel task
git push -u hse feat/12-web-login                               # push the branch (never main) …
git push origin feat/12-web-login                               # … and mirror it to our repo
gh pr create -R hse-classes/llm-ws26-bananenkrieger --base main --fill   # then edit the body (§8)
gh pr checks                                                    # CI status of the pull request
```

Raw escape hatch (same container, explicit commands):

```bash
docker compose run --rm -T tools pnpm -r test
docker compose run --rm -T tools sh -c "cd backend && uv run pytest"
docker compose run --rm -T tools sh -c "cd backend && uv run alembic upgrade head"
```

### Code knowledge graph (Graphify, optional)

The Graphify skill in `.claude/skills/graphify` builds a local graph of the code. Building and
querying the code graph needs no LLM and no API key, and nothing leaves the machine. It is a
navigation aid, not a rule: reading the source is always allowed, and the source wins if they differ.

```bash
uv tool install graphifyy         # once per machine (the PyPI name really has two "y")
graphify update .                 # build or refresh graphify-out/ (git-ignored)
graphify explain "get_current_user"            # one symbol and its connections
graphify path "savePageFromMenu" "savePage"    # how two symbols are connected
graphify query "how is an uploaded item stored"
```

Refresh the graph after larger changes; a stale graph gives stale answers.
