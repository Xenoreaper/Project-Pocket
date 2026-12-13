/**
 * Playwright configuration for the end-to-end tests (`make e2e`, issue #15).
 *
 * The tests drive the real web app in a real browser against the real backend.
 * `docker/e2e/run.sh` starts that stack in a throwaway Compose project and runs
 * Playwright inside the official Playwright image, where the browsers are
 * already installed. This file only says where the app is and which browsers to use.
 */
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  // Every test creates its own user, so tests cannot disturb each other and may
  // run side by side. Two workers keep the run short without overloading a small CI machine.
  fullyParallel: true,
  workers: 2,
  // No retries: a flaky test should be fixed, not hidden. (A retry would also
  // make a real race condition in the app look like a pass.)
  retries: 0,
  // Fail the run if someone leaves a `test.only` in the code.
  forbidOnly: true,
  // Extraction runs in the background, so a few steps poll for a result. The
  // limits are generous because a CI machine can be slow.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // "list" prints one line per test; the HTML report is what CI uploads on failure.
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  outputDir: "test-results",
  use: {
    // The web container (nginx) serves the app and forwards /api to the backend, so
    // pages and API calls share one origin, as in production. Inside the Compose
    // network it is reachable as http://web.pocket.test (a dotted alias, because
    // the browsers refuse to connect to the one-word name "web").
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    // A trace (clicks, network, DOM snapshots) is recorded only for a failed test.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // The extension supports Chrome and Firefox, so the web app is tested in both engines.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
});
