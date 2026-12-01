import { test, expect } from "@playwright/test";

// Demo mode blocks every offer write (the actions early-return on isDemoMode),
// so this covers the read path: tab navigation, grouping, the disclosures, and
// the import modal opening. The mutations are covered by the action unit tests.

test.describe("card offers", () => {
  test("the Offers tab is reachable from Accounts", async ({ page }) => {
    await page.goto("/accounts");
    await page.getByRole("link", { name: "Offers" }).click();
    await expect(page).toHaveURL(/\/accounts\/offers$/);
    await expect(page.getByRole("link", { name: "Offers" })).toHaveAttribute("aria-current", "page");
  });

  test("relevant offers render grouped by card", async ({ page }) => {
    await page.goto("/accounts/offers");

    const flex = page.locator("section", { has: page.getByRole("heading", { name: "Freedom Flex" }) }).first();
    await expect(flex.getByText("Whole Foods Market")).toBeVisible();
    await expect(flex.getByText("10% back")).toBeVisible();
    await expect(flex.getByText("Shell")).toBeVisible();

    const sapphire = page.locator("section", { has: page.getByRole("heading", { name: "Sapphire Preferred" }) }).first();
    await expect(sapphire.getByText("Delta Air Lines")).toBeVisible();
    await expect(sapphire.getByText("Chipotle")).toBeVisible();
  });

  test("an offer shows its expiry and matched-visit counts", async ({ page }) => {
    await page.goto("/accounts/offers");
    const row = page.locator("li", { has: page.getByText("Whole Foods Market") }).first();
    await expect(row.getByText("5 days left")).toBeVisible();
    await expect(row.getByText("9 visits")).toBeVisible();
  });

  test("low-scoring and hidden offers sit behind disclosures", async ({ page }) => {
    await page.goto("/accounts/offers");

    await expect(page.getByText("Sunglass Hut")).not.toBeVisible();
    await page.getByText("2 more offers").click();
    await expect(page.getByText("Sunglass Hut")).toBeVisible();
    await expect(page.getByText("Hertz")).toBeVisible();

    await expect(page.getByText("Peloton")).not.toBeVisible();
    await page.getByText("1 hidden").click();
    await expect(page.getByText("Peloton")).toBeVisible();
  });

  test("the import modal opens and explains the bookmarklet", async ({ page }) => {
    await page.goto("/accounts/offers");
    await page.getByRole("button", { name: "Import offers" }).click();
    const modal = page.getByRole("dialog", { name: "Import card offers" });
    await expect(modal).toBeVisible();
    await expect(modal.getByText(/run the bookmarklet/)).toBeVisible();
    await expect(modal.getByLabel("Bookmarklet output")).toBeVisible();
  });

  test("per-offer manage controls are present", async ({ page }) => {
    await page.goto("/accounts/offers");
    const row = page.locator("li", { has: page.getByText("Whole Foods Market") }).first();
    await expect(row.getByRole("button", { name: "Pin Whole Foods Market" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Hide Whole Foods Market" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Mark Whole Foods Market used" })).toBeVisible();
  });
});
