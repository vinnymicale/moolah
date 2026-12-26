import { test, expect, type Page } from "@playwright/test";

// Refunds, merging categories, saved filters, reconciling and contribution
// schedules, through the UI on the server that allows writes (see
// playwright.config.ts). Names carry a stamp so the tests can run again on the
// same database.
const STAMP = Date.now();

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

async function signIn(page: Page) {
  await page.goto("/signin");
  await page.getByPlaceholder("Your name").fill("Demo User");
  await page.getByPlaceholder("Password", { exact: true }).fill("demodemo123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

test("a refund shows as money back in an expense category", async ({ page }) => {
  await page.goto("/transactions");
  await page.locator("main").getByRole("button", { name: "Add", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Refund" }).click();
  await dialog.getByPlaceholder("0.00").first().fill("12.34");
  await dialog.getByPlaceholder("e.g. Groceries at Costco").fill(`Refund ${STAMP}`);
  await dialog.locator("select").first().selectOption({ label: "Groceries" });
  await dialog.getByRole("button", { name: /^(Add|Save)/ }).last().click();
  await expect(dialog).toBeHidden();

  await page.goto(`/transactions?q=${STAMP}`);
  const main = page.locator("main");
  await expect(main.getByText("+$12.34").first()).toBeVisible();
  await expect(main.getByText("--$")).toHaveCount(0);

  // Reopening it shows the plain amount, still as a refund.
  await main.getByText(`Refund ${STAMP}`).first().click();
  await expect(dialog.getByPlaceholder("0.00").first()).toHaveValue("12.34");
  await expect(dialog.getByText("instead of counting as income")).toBeVisible();
});

test("one category can be merged into another", async ({ page }) => {
  await page.goto("/categories");
  const main = page.locator("main");
  const dialog = page.getByRole("dialog");
  for (const name of [`Old ${STAMP}`, `New ${STAMP}`]) {
    await main.getByRole("button", { name: "Add category" }).click();
    await dialog.getByPlaceholder("Groceries").fill(name);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(main.getByText(name, { exact: true })).toBeVisible();
  }
  await main.locator("li").filter({ hasText: `Old ${STAMP}` }).getByTitle("Edit").click();
  await dialog.getByRole("button", { name: "Merge" }).click();
  await dialog.getByLabel("Merge into").selectOption({ label: `New ${STAMP}` });
  await dialog.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(main.getByText(`Old ${STAMP}`, { exact: true })).toHaveCount(0);
  await expect(main.getByText(`New ${STAMP}`, { exact: true })).toBeVisible();
});

test("saved filters follow the login to another browser", async ({ page, browser }) => {
  // One left in this browser from before filters were kept on the account.
  const old = { name: `Browser ${STAMP}`, search: "x", types: [], statuses: [], cats: [], accts: [] };
  await page.evaluate((f) => localStorage.setItem("txnSavedFilters", JSON.stringify([f])), old);
  await page.goto("/transactions?amin=5&amax=20");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("txnSavedFilters"))).toBe("[]");

  await page.getByRole("main").getByTitle("Save this filter combination").click();
  await page.getByRole("dialog").getByRole("textbox").fill(`Small ${STAMP}`);
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  const other = await browser.newContext();
  const elsewhere = await other.newPage();
  await signIn(elsewhere);
  await elsewhere.goto("/transactions");
  // While a page streams in, the server's hidden copy of it can sit outside main
  // for a moment after the real one appears.
  const picker = elsewhere.getByRole("main").getByLabel("Apply a saved filter");
  await expect(picker.locator("option", { hasText: `Browser ${STAMP}` })).toHaveCount(1);
  // Retry the choice in case it lands before hydration.
  await expect(async () => {
    await picker.selectOption({ label: `Small ${STAMP}` });
    await expect(elsewhere).toHaveURL(/amin=5/, { timeout: 1000 });
  }).toPass();
  await expect(elsewhere).toHaveURL(/amax=20/);
  await other.close();
});

test("an account is reconciled against a statement, then reopened", async ({ page }) => {
  await page.goto("/accounts");
  await page.getByRole("link", { name: "Reconcile" }).click();
  await expect(page).toHaveURL(/\/accounts\/reconcile/);
  const main = page.locator("main");
  await main.getByLabel(/^Starting balance/).fill("100");
  await main.getByLabel(/^Ending balance/).fill("100");
  const finish = main.getByRole("button", { name: "Finish" });
  await expect(finish).toBeEnabled();

  // Ticking a transaction the statement doesn't have throws it off.
  await main.getByRole("checkbox").first().check();
  await expect(main.getByText("Still off by")).toBeVisible();
  await expect(finish).toBeDisabled();
  await main.getByRole("checkbox").first().uncheck();

  await finish.click();
  await expect(main.getByText("Picks up from $100.00")).toBeVisible();
  await main.getByRole("button", { name: "Undo" }).click();
  await main.getByRole("button", { name: "Click to confirm" }).click();
  await expect(main.getByLabel(/^Starting balance/)).toBeVisible();
});

// Here rather than in retirement.spec.ts, whose demo server never saves. The other
// server reads the same database, so the amount is too small to move its answer.
test("a contribution schedule can be added and is still there after a reload", async ({ page }) => {
  await page.goto("/retirement?tab=details#contributions");
  const card = page.getByRole("main").locator("#contributions");
  const amount = `1.${(STAMP % 90) + 10}`;
  const edit = card.getByRole("button", { name: `Edit Roth IRA, Roth, $${amount} monthly` });

  await card.getByRole("button", { name: "Add a schedule" }).click();
  await card.getByLabel("Account").selectOption("Roth IRA");
  await card.getByLabel("Amount").fill(amount);
  await card.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeVisible();
  await page.reload();
  await expect(edit).toBeVisible();

  await edit.click();
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(edit).toHaveCount(0);
});
