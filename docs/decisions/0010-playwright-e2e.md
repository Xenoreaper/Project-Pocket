# ADR 0010 — End-to-end tests with Playwright in Docker

- **Status:** accepted
- **Date:** 2026-12-13
- **Deciders:** Project Pocket team (2 people); the new dev dependency and the CI job were
  approved on 2026-12-13 (AGENTS.md §3 rule 2).

## Context

Issue #15 asks for end-to-end tests of the main flows. Unit tests (Vitest, pytest) mock the network,
and `make integration-test` only talks to the API. Nothing yet checks that the built web app, nginx,
the backend and the background extraction work together in a real browser. The extension supports
Chrome and Firefox, so the web app should be tested in both engines. Everything in this project runs
in Docker, so the tests must not need a local Node, Python or browser.

## Decision

1. **Playwright (`@playwright/test` 1.66.0, exact version, dev dependency)** in a new workspace
   package `apps/e2e`. It has no `test` or `coverage` script, so `pnpm test` and `make verify`
   stay fast and need no browser; `make e2e` runs it.
2. **Browsers come from the official image** `mcr.microsoft.com/playwright:v1.66.0-noble`, used by
   the Compose service `e2e` (profile `e2e`). The image tag must equal the package version;
   both are pinned and noted next to each other. The tools image stays free of browsers.
3. **`make e2e` = `docker/e2e/run.sh`**, built like `make integration-test`: a throwaway Compose
   project `pocket-e2e` (own ports 18100/13100), `--env-file /dev/null`, `up --build --wait`,
   run the tests inside the project network against the web container (nginx, same origin as in
   production), `down --volumes` in a `trap`. Local accounts only, no LLM provider, background worker on.
4. **Seed through the real API, assert in the UI.** The extension cannot be driven by Playwright
   (no context-menu clicks), so tests upload pages with `POST /api/items` exactly as the extension
   does. Every test registers its own random user, so tests are independent and parallel.
5. **Chromium and Firefox projects**, no retries (a flaky test is fixed, not hidden).
6. **CI:** a fourth job `e2e` that runs `make e2e` and uploads the HTML report and traces as an
   artifact only when it fails.
7. **Not included:** an extension E2E test. It needs a headed Chromium with a persistent context and
   the built extension; the useful part (saving) is covered by unit tests, and the context menu
   cannot be clicked anyway. It can be added later as a separate Playwright project.

Side effect in `docker-compose.yml`: the `web` service gets the extra network alias
`web.pocket.test`. Chromium and Firefox in the Playwright container refused to connect to the
one-word name `web` (curl and Node resolved it fine), but reach a dotted name. The alias changes
nothing for the normal stack.

## Alternatives considered

- **Cypress:** also works, and supports Firefox. We prefer Playwright because it ships one
  official Docker image with Chromium, Firefox and WebKit that matches the package version, runs
  tests in parallel without a paid service, and has a built-in API client (`request`) that makes
  seeding through the REST API a one-liner. Not measured; a judgement call.
- **Only unit tests (status quo):** cheap, but they mock `fetch`, so they cannot catch a broken
  nginx proxy, a wrong download header, or the background worker not delivering a result.
- **Install browsers in the tools image:** one image for everything, but it adds several hundred
  MB to every `make install`, and the browser version must still match the package version.
- **Run Playwright natively on the host:** violates "no local toolchain".

## Consequences

- A new dev dependency (`@playwright/test`) and a ~2 GB image pulled once (cached by Docker).
- `make e2e` takes about 30 s with a warm cache (about 12 s of tests); CI is a few minutes longer.
- Upgrading Playwright means changing the version in `apps/e2e/package.json` **and** the image tag
  in `docker-compose.yml`; a mismatch makes Playwright fail with "browser not found".
- Only one `make e2e` or `make integration-test` at a time per machine is still advisable (fixed
  project names; ports differ, so they do not clash).
