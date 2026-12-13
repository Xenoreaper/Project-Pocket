#!/bin/sh
# End-to-end test runner: `make e2e` (issue #15).
#
# Starts the real stack (backend + web app) in a throwaway Compose project, runs
# the Playwright tests in apps/e2e from the official Playwright image against it,
# and removes everything again, also when a test fails.
#
# The stack uses local accounts only (no Keycloak, no LDAP), no LLM provider
# (so no network access is needed), and the normal background extraction worker.
#
# The project name "pocket-e2e" keeps containers, network and volumes apart from
# a normal `docker compose up` and from `make integration-test` ("pocket-it").
# The host ports below differ from the defaults and from the integration test,
# so the two test stacks do not clash with each other either.

# Stop at the first failing command (-e) and on unset variables (-u).
set -eu

# Work from the repo root, wherever the script is started from.
cd "$(dirname "$0")/../.."

# --env-file /dev/null: ignore the developer's .env, so the test always runs
# with exactly the settings below.
compose() {
  docker compose --project-name pocket-e2e --env-file /dev/null "$@"
}

# Remove containers, network and volumes, also when a test fails or the script
# is interrupted. `trap ... EXIT` runs the function whenever the script ends.
cleanup() {
  echo "==> Removing the test stack"
  compose --profile e2e down --volumes --remove-orphans
}
trap cleanup EXIT

# Host ports away from the defaults (8000/3000) and from the integration test
# (18000), so nothing collides. The tests themselves use the internal network.
export BACKEND_PORT=18100 WEB_PORT=13100
# An empty value would switch the worker off in some setups; state it explicitly:
# the extraction worker is on and looks for new work every second (default 2).
export POCKET_EXTRACTION_WORKER_ENABLED=true POCKET_EXTRACTION_POLL_SECONDS=1
# No LLM provider: a page without recipe data must end as "failed" (the tests
# expect that) and the run never needs network access to an LLM host.
export POCKET_LLM_PROVIDER=

echo "==> Starting the stack"
# --build: use the current sources. --wait: return when both health checks pass.
compose up --detach --build --wait backend web

echo "==> Running the Playwright tests"
# `|| status=$?` keeps a failing test run from ending the script before the
# report files get their owner back (the container runs as root, like the
# tools container, so files it writes would otherwise belong to root on the host).
status=0
compose --profile e2e run --rm -T e2e \
  sh -c './node_modules/.bin/playwright test; code=$?; chown -R --reference=package.json playwright-report test-results 2>/dev/null; exit $code' \
  || status=$?

if [ "$status" -ne 0 ]; then
  echo "==> E2E tests failed (report: apps/e2e/playwright-report/index.html)"
  exit "$status"
fi
echo "==> E2E tests passed"
