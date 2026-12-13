/**
 * End-to-end tests of the item list, filters, detail view, recipe editing and
 * exports in the web app.
 *
 * Each test registers its own user and seeds pages through `POST /api/items`
 * (see helpers.ts). The real background worker then extracts the recipes, so
 * these tests also cover "upload -> extraction -> what the user sees".
 */
import { expect, test } from "@playwright/test";
import {
  createUser,
  itemCard,
  loginViaUi,
  recipeJsonLd,
  seedItem,
  TOMATO_SOUP,
  waitForExtraction,
} from "./helpers";

test.describe("item list", () => {
  test("shows seeded pages and the badge of a page without a recipe", async ({ page, request }) => {
    const user = await createUser(request);
    const soup = await seedItem(request, user, {
      title: "Tomato Soup page",
      jsonLd: [recipeJsonLd(TOMATO_SOUP.name)],
    });
    const blank = await seedItem(request, user, { title: "Page without recipe" });
    // The worker extracts in the background: a recipe page becomes "ok", a page
    // without JSON-LD becomes "failed" (the LLM fallback is switched off).
    expect(await waitForExtraction(request, user, soup)).toBe("ok");
    expect(await waitForExtraction(request, user, blank)).toBe("failed");

    await loginViaUi(page, user);

    await expect(itemCard(page, "Tomato Soup page")).toBeVisible();
    await expect(itemCard(page, "Page without recipe")).toBeVisible();
    // Since #50 every card carries its badge: a complete recipe from the page's own data,
    // with exports; a failed page "No recipe", without exports.
    await expect(itemCard(page, "Tomato Soup page").getByText("From page data")).toBeVisible();
    await expect(
      itemCard(page, "Tomato Soup page").getByRole("button", { name: "CSV" }),
    ).toBeVisible();
    await expect(itemCard(page, "Page without recipe").getByText("No recipe")).toBeVisible();
    await expect(
      itemCard(page, "Page without recipe").getByRole("button", { name: "CSV" }),
    ).toHaveCount(0);
    await expect(page.getByText("1–2 of 2")).toBeVisible();
  });

  test("a page uploaded just before opening the list ends up with its recipe after reloads", async ({
    page,
    request,
  }) => {
    const user = await createUser(request);
    // Upload and open the list at once: the worker may not have finished yet.
    const item = await seedItem(request, user, {
      title: "Slow soup",
      jsonLd: [recipeJsonLd("Slow Soup")],
    });
    await loginViaUi(page, user);
    const card = itemCard(page, "Slow soup");
    await expect(card).toBeVisible();

    // `toPass` repeats the block (reload + check) until it passes: the badge is
    // "Extracting…" or absent at first and the export buttons appear once the recipe is "ok".
    await expect(async () => {
      await page.reload();
      await expect(card.getByRole("button", { name: "CSV" })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(card.getByText("Extracting…")).toHaveCount(0);
    expect(await waitForExtraction(request, user, item)).toBe("ok");
  });

  test("search, category and tag filters narrow the list and reset restores it", async ({
    page,
    request,
  }) => {
    const user = await createUser(request);
    await seedItem(request, user, {
      title: "Tomato Soup page",
      tags: ["soup"],
      jsonLd: [recipeJsonLd(TOMATO_SOUP.name)],
    });
    await seedItem(request, user, {
      title: "Pancakes page",
      tags: ["sweet"],
      jsonLd: [recipeJsonLd("Pancakes")],
    });
    await seedItem(request, user, { title: "Bird house", category: "diy", tags: ["wood"] });

    await loginViaUi(page, user);
    await expect(page.getByText("1–3 of 3")).toBeVisible();

    // Search: the box has the ARIA role "searchbox" (a plain `getByLabel` would
    // also match the surrounding section's aria-label).
    await page.getByRole("searchbox").fill("pancakes");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("1–1 of 1")).toBeVisible();
    await expect(itemCard(page, "Pancakes page")).toBeVisible();
    await expect(itemCard(page, "Tomato Soup page")).toHaveCount(0);

    // Reset brings all three back.
    await page.getByRole("button", { name: "Reset filters" }).click();
    await expect(page.getByText("1–3 of 3")).toBeVisible();

    // Category select: the options come from the user's own items.
    await page.getByLabel("Category").selectOption({ label: "DIY Projects" });
    await expect(page.getByText("1–1 of 1")).toBeVisible();
    await expect(itemCard(page, "Bird house")).toBeVisible();
    await page.getByRole("button", { name: "Reset filters" }).click();

    // Tag select.
    await page.getByLabel("Tag").selectOption({ label: "soup" });
    await expect(page.getByText("1–1 of 1")).toBeVisible();
    await expect(itemCard(page, "Tomato Soup page")).toBeVisible();

    // A search without a hit shows the "no match" text.
    await page.getByRole("button", { name: "Reset filters" }).click();
    await page.getByRole("searchbox").fill("does-not-exist");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("No pages match these filters.")).toBeVisible();
  });
});

test.describe("detail view and editing", () => {
  test("the detail view shows the extracted recipe", async ({ page, request }) => {
    const user = await createUser(request);
    const item = await seedItem(request, user, {
      title: "Tomato Soup page",
      jsonLd: [recipeJsonLd(TOMATO_SOUP.name)],
    });
    await waitForExtraction(request, user, item);

    await loginViaUi(page, user);
    await itemCard(page, "Tomato Soup page")
      .getByRole("button", { name: /Details/ })
      .click();

    await expect(page.getByRole("heading", { name: "Tomato Soup page", level: 2 })).toBeVisible();
    const recipe = page.getByRole("region", { name: "Recipe" });
    await expect(recipe.getByRole("heading", { name: TOMATO_SOUP.name })).toBeVisible();
    await expect(recipe.getByText(TOMATO_SOUP.ingredient)).toBeVisible();
    await expect(recipe.getByText(TOMATO_SOUP.step)).toBeVisible();
    await expect(recipe.getByText("4 servings")).toBeVisible();

    // Back in the list, the card's badge says where the recipe comes from: the page's own
    // data, not an AI (since #50 the badge is shown in the list only).
    await page.getByRole("button", { name: "Back to the list" }).click();
    await expect(itemCard(page, "Tomato Soup page").getByText("From page data")).toBeVisible();
  });

  test("an edited recipe is saved, confirmed and survives a reload", async ({ page, request }) => {
    const user = await createUser(request);
    const item = await seedItem(request, user, {
      title: "Tomato Soup page",
      tags: ["soup"],
      jsonLd: [recipeJsonLd(TOMATO_SOUP.name)],
    });
    await waitForExtraction(request, user, item);

    await loginViaUi(page, user);
    await itemCard(page, "Tomato Soup page")
      .getByRole("button", { name: /Details/ })
      .click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();

    const form = page.getByRole("form", { name: "Edit" });
    await form.getByLabel("Recipe name").fill("Better Tomato Soup");
    await form.getByLabel("Ingredients (one per line)").fill("2 kg tomatoes\n1 pinch of love");
    await form.getByLabel("Tags (separated by commas)").fill("soup, edited");
    await form.getByRole("button", { name: "Save" }).click();

    // The form closes and the recipe reloads with the new content.
    await expect(form).toHaveCount(0);
    const recipe = page.getByRole("region", { name: "Recipe" });
    await expect(recipe.getByRole("heading", { name: "Better Tomato Soup" })).toBeVisible();
    await expect(recipe.getByText("1 pinch of love")).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: /^edited$/ })).toBeVisible();

    // It is stored on the server, not only shown: after a reload the list card carries the
    // "Confirmed" badge (status "done", ADR 0009). Since #50 the badge lives in the list only.
    await page.reload();
    const card = itemCard(page, "Tomato Soup page");
    await expect(card.getByText("Confirmed")).toBeVisible();
    await expect(card.getByText("Edited by you")).toBeVisible();
    await card.getByRole("button", { name: /Details/ }).click();
    await expect(
      page
        .getByRole("region", { name: "Recipe" })
        .getByRole("heading", { name: "Better Tomato Soup" }),
    ).toBeVisible();
  });
});

test.describe("export", () => {
  test("Mealie JSON and CSV downloads contain the recipe name", async ({ page, request }) => {
    const user = await createUser(request);
    const item = await seedItem(request, user, {
      title: "Tomato Soup page",
      jsonLd: [recipeJsonLd(TOMATO_SOUP.name)],
    });
    await waitForExtraction(request, user, item);

    await loginViaUi(page, user);
    const card = itemCard(page, "Tomato Soup page");

    // Start waiting for the download before the click that causes it, otherwise
    // the event could fire before the test listens.
    const jsonDownload = page.waitForEvent("download");
    await card.getByRole("button", { name: "Mealie JSON" }).click();
    const jsonFile = await jsonDownload;
    // The backend names the file after the recipe ("Tomato Soup" -> tomato-soup).
    expect(jsonFile.suggestedFilename()).toBe("tomato-soup.mealie.json");
    const json = await readDownload(jsonFile);
    expect(JSON.parse(json)).toMatchObject({ "@type": "Recipe", name: TOMATO_SOUP.name });
    await expect(card.getByText("Mealie JSON downloaded.")).toBeVisible();

    const csvDownload = page.waitForEvent("download");
    await card.getByRole("button", { name: "CSV", exact: true }).click();
    const csvFile = await csvDownload;
    expect(csvFile.suggestedFilename()).toBe("tomato-soup.csv");
    const csv = await readDownload(csvFile);
    expect(csv).toContain(TOMATO_SOUP.name);
    expect(csv).toContain(TOMATO_SOUP.ingredient);
    await expect(card.getByText("CSV downloaded.")).toBeVisible();
  });
});

/**
 * Read the text of a finished Playwright download.
 *
 * @param download the download event's object
 * @returns the file content as UTF-8 text
 */
async function readDownload(download: import("@playwright/test").Download): Promise<string> {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf-8");
}
