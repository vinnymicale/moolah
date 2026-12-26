import { test, expect, type Page } from "@playwright/test";

// Runs against the non-demo server (see playwright.config.ts): real sign-in,
// writes allowed. The admin is the seeded owner; the member is created by this
// test through the UI, which is the flow under test.
//
// Serial, because the tests share one household and the later ones use the member
// and the audit entries the first one makes.
test.describe.configure({ mode: "serial" });

const ADMIN_NAME = "Demo User";
const ADMIN_PASSWORD = "demodemo123";

const MEMBER_NAME = `E2E Member ${Date.now()}`;
const MEMBER_TEMP_PASSWORD = "temp-password-1";
const MEMBER_NEW_PASSWORD = "member-password-2";

async function signIn(page: Page, name: string, password: string) {
  await page.goto("/signin");
  await page.getByPlaceholder("Your name").fill(name);
  await page.getByPlaceholder("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // The form signs in with redirect:false and then sets window.location itself,
  // so the click resolves well before the app is actually reachable. Without
  // this wait the next goto() races the redirect and lands back on sign-in.
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

test("an admin adds a member and denies them a page", async ({ page, browser }) => {
  await signIn(page, ADMIN_NAME, ADMIN_PASSWORD);
  await page.goto("/settings");
  const main = page.locator("main");
  await expect(main.getByText("Household members")).toBeVisible();

  // 1. Add the member with a temporary password.
  await main.getByRole("button", { name: "New member" }).click();
  await main.getByPlaceholder("Name").fill(MEMBER_NAME);
  await main.getByPlaceholder("Temporary password").fill(MEMBER_TEMP_PASSWORD);
  await main.getByRole("button", { name: "Add member" }).click();

  // The name also turns up in the audit log below, so match the member row by
  // the control only a row has rather than by the name alone.
  const row = main.locator("li").filter({ has: page.getByTitle("Permissions") }).filter({ hasText: MEMBER_NAME });
  await expect(row).toBeVisible();

  // 2. Block their view of budgets and their use of the assistant. A member gets
  // the assistant by default, so blocking it proves the override, not the role.
  await row.getByTitle("Permissions").click();
  const budgets = row.locator("li").filter({ hasText: "View budgets" });
  await budgets.getByRole("button", { name: "Block" }).click();
  const chat = row.locator("li").filter({ hasText: "Use the finance assistant" });
  await chat.getByRole("button", { name: "Block" }).click();
  await main.getByRole("button", { name: "Save permissions" }).click();
  await expect(main.getByText("Saved.")).toBeVisible();

  // 3. A separate browser context is the whole point: two people signed in at
  // once on one server, each with their own session and permissions.
  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  await signIn(memberPage, MEMBER_NAME, MEMBER_TEMP_PASSWORD);

  // An admin-created account can't reach the app on the password its admin chose.
  await expect(memberPage).toHaveURL(/\/change-password/);
  await memberPage.getByPlaceholder("Temporary password").fill(MEMBER_TEMP_PASSWORD);
  await memberPage.getByPlaceholder("New password", { exact: true }).fill(MEMBER_NEW_PASSWORD);
  await memberPage.getByPlaceholder("Confirm new password").fill(MEMBER_NEW_PASSWORD);
  await memberPage.getByRole("button", { name: "Save password" }).click();
  await expect(memberPage).not.toHaveURL(/\/change-password/);

  // 4. The denied page is gone from the nav and unreachable by URL.
  const memberNav = memberPage.locator("nav");
  await expect(memberNav.getByRole("link", { name: "Budgets" })).toHaveCount(0);
  await memberPage.goto("/budgets");
  await expect(memberPage).toHaveURL(/localhost:3101\/$/);

  // 5. No way into the assistant - the route would 403 anyway, so the button
  // going missing is the point.
  await expect(memberPage.getByRole("button", { name: "Open finance assistant" })).toHaveCount(0);

  // 6. What they still have works.
  await expect(memberNav.getByRole("link", { name: "Transactions" })).toBeVisible();
  await memberPage.goto("/transactions");
  await expect(memberPage).toHaveURL(/\/transactions/);
  await expect(memberPage.locator("main")).toBeVisible();

  // 7. The admin's own session survived all of that untouched.
  await page.goto("/settings");
  await expect(main.getByText("Household members")).toBeVisible();
  const activity = main.locator("li").filter({ hasText: MEMBER_NAME }).filter({ hasText: "member." });
  await expect(activity.filter({ hasText: "member.add" })).toHaveCount(1);
  await expect(activity.filter({ hasText: "member.capabilities" })).toHaveCount(1);

  await memberContext.close();
});

test("a member cannot reach settings", async ({ page }) => {
  await signIn(page, MEMBER_NAME, MEMBER_NEW_PASSWORD);
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/no-access/);
});

test("an owner's scenario reaches a member, who needs permission to change it", async ({ page, browser }) => {
  const name = `E2E Scenario ${Date.now()}`;
  await signIn(page, ADMIN_NAME, ADMIN_PASSWORD);
  await page.goto("/retirement");
  const main = page.getByRole("main");
  const panel = main.getByRole("complementary", { name: "Try a scenario" });
  await main.getByRole("button", { name: "Try a scenario" }).click();
  await panel.getByRole("textbox", { name: "Yearly spending" }).fill("52000");
  await panel.getByRole("textbox", { name: "Scenario name" }).fill(name);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByText("Saved.")).toBeVisible();
  await expect(main.getByRole("button", { name, exact: true })).toBeVisible();

  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  const memberMain = memberPage.getByRole("main");
  const memberPanel = memberMain.getByRole("complementary", { name: "Try a scenario" });
  await signIn(memberPage, MEMBER_NAME, MEMBER_NEW_PASSWORD);
  await memberPage.goto("/retirement");
  await memberMain.getByRole("button", { name, exact: true }).click();
  await expect(memberPanel.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await expect(memberPanel.getByRole("button", { name: "Make this the plan" })).toBeVisible();

  await page.goto("/settings");
  const row = main.locator("li").filter({ has: page.getByTitle("Permissions") }).filter({ hasText: MEMBER_NAME });
  await row.getByTitle("Permissions").click();
  await row.locator("li").filter({ hasText: "Edit the retirement plan" }).getByRole("button", { name: "Block" }).click();
  await main.getByRole("button", { name: "Save permissions" }).click();
  await expect(main.getByText("Saved.")).toBeVisible();

  await memberPage.goto("/retirement");
  await memberMain.getByRole("button", { name, exact: true }).click();
  await expect(memberPanel.getByRole("textbox", { name: "Yearly spending" })).toHaveValue("$52,000");
  await expect(memberPanel.getByRole("button", { name: "Reset" })).toBeVisible();
  await expect(memberMain.getByRole("button", { name: /^(Save|Save as new|Make this the plan|Delete .*)$/ })).toHaveCount(0);
  await memberContext.close();

  await page.goto("/retirement");
  await main.getByRole("button", { name: `Delete ${name}` }).click();
  await main.getByRole("button", { name: `Confirm delete ${name}` }).click();
  await expect(main.getByRole("button", { name, exact: true })).toHaveCount(0);
});

test("a scenario that removes an item can be saved and applied again", async ({ page }) => {
  const stamp = Date.now();
  const scenario = `E2E Removes ${stamp}`;
  const [first, second] = [`E2E First ${stamp}`, `E2E Second ${stamp}`];
  await signIn(page, ADMIN_NAME, ADMIN_PASSWORD);
  await page.goto("/retirement?tab=details");
  const main = page.getByRole("main");
  const items = main.locator("#dated-items");
  const panel = main.getByRole("complementary", { name: "Try a scenario" });
  const dialog = main.getByRole("dialog", { name: "Make this the plan" });

  // Both fall after the plan ends, so suites reading this plan meanwhile see the same answer.
  for (const name of [first, second]) {
    await items.getByRole("button", { name: "Add income or a cost" }).click();
    await items.getByLabel("Name", { exact: true }).fill(name);
    await items.getByLabel("Yearly amount").fill("1");
    await items.getByLabel("First year").fill("2100");
    await items.getByRole("button", { name: "Save", exact: true }).click();
    await expect(items.getByRole("heading", { name })).toBeVisible();
  }

  await page.goto("/retirement");
  await main.getByRole("button", { name: "Try a scenario" }).click();
  await panel.getByRole("checkbox", { name: first }).uncheck();
  await panel.getByRole("textbox", { name: "Scenario name" }).fill(scenario);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByText("Saved.")).toBeVisible();

  const apply = async (removed: string) => {
    await panel.getByRole("button", { name: "Make this the plan" }).click();
    await expect(dialog.getByRole("listitem")).toHaveText(`${removed} will be removed`);
    await dialog.getByRole("button", { name: "Make this the plan" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel).toHaveCount(0);
  };

  // Someone else renames the item while the changes are waiting to be confirmed.
  const renamed = `E2E Renamed ${stamp}`;
  await panel.getByRole("button", { name: "Make this the plan" }).click();
  await expect(dialog.getByRole("listitem")).toHaveText(`${first} will be removed`);
  const elsewhere = await page.context().newPage();
  await elsewhere.goto("/retirement?tab=details");
  const theirItems = elsewhere.getByRole("main").locator("#dated-items");
  await theirItems.getByRole("button", { name: `Edit ${first}` }).click();
  await theirItems.getByLabel("Name", { exact: true }).fill(renamed);
  await theirItems.getByRole("button", { name: "Save", exact: true }).click();
  await expect(theirItems.getByRole("heading", { name: renamed })).toBeVisible();

  await dialog.getByRole("button", { name: "Make this the plan" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("The plan has changed. Check the changes again.");
  await expect(dialog.getByRole("listitem")).toHaveText(`${renamed} will be removed`);
  await theirItems.page().reload();
  await expect(theirItems.getByRole("heading", { name: renamed })).toBeVisible();
  await dialog.getByRole("button", { name: "Make this the plan" }).click();
  await expect(panel).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Try a scenario" })).toBeFocused();

  // They also save over the scenario, after it has been opened here.
  await main.getByRole("button", { name: scenario, exact: true }).click();
  await elsewhere.goto("/retirement");
  const theirMain = elsewhere.getByRole("main");
  await theirMain.getByRole("button", { name: scenario, exact: true }).click();
  await theirMain.getByRole("button", { name: "Save", exact: true }).click();
  await expect(theirMain.getByText("Saved.")).toBeVisible();
  await panel.getByRole("checkbox", { name: second }).uncheck();
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("Someone else changed this scenario.");
  await expect(panel.getByRole("checkbox", { name: second })).not.toBeChecked();
  await elsewhere.close();

  // Opened afresh, it can be saved and applied again.
  await page.reload();
  await main.getByRole("button", { name: scenario, exact: true }).click();
  await expect(panel.getByRole("checkbox", { name: renamed })).toHaveCount(0);
  await panel.getByRole("checkbox", { name: second }).uncheck();
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByText("Saved.")).toBeVisible();
  await apply(second);

  await page.goto("/retirement?tab=details");
  await expect(items.getByRole("heading", { name: "Pension" })).toBeVisible();
  await expect(items.getByRole("heading", { name: String(stamp) })).toHaveCount(0);

  await page.goto("/retirement");
  await main.getByRole("button", { name: `Delete ${scenario}` }).click();
  await main.getByRole("button", { name: `Confirm delete ${scenario}` }).click();
  await expect(main.getByRole("button", { name: scenario, exact: true })).toHaveCount(0);
});
