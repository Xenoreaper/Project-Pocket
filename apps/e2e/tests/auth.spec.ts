/**
 * End-to-end tests of the login flow of the web app: wrong password, login,
 * staying logged in after a reload, and logout.
 *
 * Accounts are created through the API (the web app has no sign-up form), each
 * test with its own random user.
 */
import { expect, test } from "@playwright/test";
import { createUser, loginViaUi } from "./helpers";

test.describe("login and logout", () => {
  test("a wrong password shows an error and stays on the login form", async ({ page, request }) => {
    const user = await createUser(request);

    await page.goto("/");
    await page.getByLabel("Username").fill(user.username);
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Log in", exact: true }).click();

    // The message comes from the backend (401); `role="alert"` marks it for screen readers.
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your pocket" })).toHaveCount(0);
  });

  test("a new account logs in and sees an empty pocket", async ({ page, request }) => {
    const user = await createUser(request);

    await loginViaUi(page, user);

    await expect(page.getByText("No synced pages yet.")).toBeVisible();
  });

  test("sign-up through the form creates the account and logs in", async ({ page }) => {
    // A random name, so repeated runs against the same database do not collide.
    const username = `e2e-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password", { exact: true }).fill("e2e-test-password");
    await page.getByLabel("Repeat password").fill("e2e-test-password");
    await page.getByRole("button", { name: "Create account" }).click();

    // Registration plus the automatic login ends in the (empty) list.
    await expect(page.getByRole("heading", { name: "Your pocket" })).toBeVisible();
  });

  test("the session survives a reload and logout ends it", async ({ page, request }) => {
    const user = await createUser(request);
    await loginViaUi(page, user);

    // The session lives in localStorage, so a reload must not log the user out.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Your pocket" })).toBeVisible();

    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();

    // After logout a reload shows the login form, not the pocket.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();
  });
});
