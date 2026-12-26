import { test, expect } from "@playwright/test";

// Coverage notes:
//
// The brief for this task lists five scenarios: the wizard appearing for a user
// with accounts but no plan, completing the wizard, the populated page, recording
// a contribution, and the empty state for a user with no retirement accounts.
//
// This harness runs against a production build with DEMO_MODE=true and
// AUTH_BYPASS=true, reading a fixed seeded database (see playwright.config.ts).
// In demo mode every retirement server action in src/actions/retirement.ts
// early-returns { ok: true } without writing, and the seed script always creates
// a completed RetirementPlan plus two retirement accounts for the single demo
// user. That means:
//
// - The no-plan wizard and the "finish setup" flow cannot be reached: the demo
//   user always has a completed plan.
// - Recording a contribution cannot be observed: createContributionAction
//   returns ok without persisting, so nothing new appears in the recent list.
// - The empty state cannot be reached: the demo user always has retirement
//   accounts, and this harness has exactly one user.
//
// Those three paths are covered by unit tests in src/actions/retirement.test.ts
// instead. This spec covers what the demo harness genuinely exercises: the
// populated retirement page and the net worth growth toggle.

test.describe("retirement page", () => {
  test("renders the populated page, not the wizard or empty state", async ({ page }) => {
    await page.goto("/retirement");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Retirement" })).toBeVisible();
    await expect(main.getByText("No retirement or investment accounts yet")).not.toBeVisible();
    await expect(main.getByRole("button", { name: /finish setup/i })).not.toBeVisible();
  });

  test("answers when the household can retire, with the odds", async ({ page }) => {
    // The server's answer is only shown, never recalculated, so nothing can differ on hydration.
    const problems: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(String(e)));

    await page.goto("/retirement");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: /You can both retire in \d{4}/ })).toBeVisible();
    await expect(main.getByText(/^Ages \d+ and \d+\. The money lasts to 95 in \d+% of simulated markets\.$/)).toBeVisible();
    await expect(main.getByText(/^Your plan is \d{4}: \d+%\.$/)).toBeVisible();
    await expect(main.getByText(/^Assumes 7% growth/)).toBeVisible();
    await expect(main.getByText("This doesn't check what happens if one person dies early.")).toBeVisible();

    // The chart draws only after hydration, so by now a mismatch would have been logged.
    await expect(main.locator(".recharts-line")).toHaveCount(1);
    expect(problems.filter((p) => /hydrat|did not match|Minified React error/i.test(p))).toEqual([]);
  });

  test("shows the balance and contribution cards", async ({ page }) => {
    await page.goto("/retirement");
    const main = page.getByRole("main");
    await expect(main.getByText("Retirement balance")).toBeVisible();
    await expect(main.getByText("Monthly contribution")).toBeVisible();
  });

  test("charts the middle outcome and the likely range", async ({ page }) => {
    await page.goto("/retirement");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: /^Balance if you retire in \d{4}$/ })).toBeVisible();
    await expect(main.locator(".recharts-legend-item").filter({ hasText: "Middle outcome" })).toBeVisible();
    await expect(main.locator(".recharts-legend-item").filter({ hasText: "Likely range" })).toBeVisible();
    await expect(main.locator(".recharts-area")).toHaveCount(1);
  });

  test("lists both people, with the viewer marked", async ({ page }) => {
    await page.goto("/retirement");
    const people = page.getByRole("main").locator("#people");
    await expect(people.getByRole("heading", { name: "People" })).toBeVisible();
    await expect(people.getByRole("heading", { name: /Demo User/ })).toContainText("You");
    await expect(people.getByRole("heading", { name: "Alex" })).toBeVisible();
  });

  test("shows contribution limits once per person", async ({ page }) => {
    await page.goto("/retirement");
    const limits = page.getByRole("main").locator(".card").filter({ hasText: /Contribution limits \(\d{4}\)/ });
    await expect(limits.getByRole("heading", { name: "Demo User" })).toHaveCount(1);
    await expect(limits.getByRole("heading", { name: "Alex" })).toHaveCount(1);
  });

  test("renders the remaining panels", async ({ page }) => {
    await page.goto("/retirement");
    const main = page.getByRole("main");
    await expect(main.getByText("Growth, last 12 months")).toBeVisible();
    await expect(main.getByRole("heading", { name: /^Contributions counting toward/ })).toBeVisible();
    await expect(main.getByRole("heading", { name: "Plan settings" })).toBeVisible();
  });

  test("edits a person in one form", async ({ page }) => {
    await page.goto("/retirement");
    const people = page.getByRole("main").locator("#people");
    await people.getByRole("button", { name: "Edit Alex" }).click();
    await expect(people.getByLabel("Name", { exact: true })).toHaveValue("Alex");
    await expect(people.getByLabel(/^Monthly benefit at full retirement age/)).toHaveValue("1900");
    await expect(people.getByRole("button", { name: "Save" })).toHaveCount(1);
    await people.getByRole("button", { name: "Cancel" }).click();
    await expect(people.getByRole("button", { name: "Save" })).toHaveCount(0);
  });

  test("fills in the usual Social Security cut when it is switched on", async ({ page }) => {
    await page.goto("/retirement");
    const settings = page.getByRole("main").locator("#plan-settings");
    await settings.getByRole("button", { name: "Edit plan settings" }).click();
    await expect(settings.getByLabel("Cut (%)")).toHaveCount(0);
    await settings.getByLabel("Plan for a Social Security cut").check();
    await expect(settings.getByLabel("Cut (%)")).toHaveValue("22");
    await expect(settings.getByLabel("First year of the cut")).toHaveValue("2033");
  });

  test("expands the YTD totals form with a box per source", async ({ page }) => {
    await page.goto("/retirement");
    const main = page.getByRole("main");
    await expect(main.getByText("Totals come from your logged contributions.")).toBeVisible();

    // The labels carry the selected tax year, so match around it.
    const save = main.getByRole("button", { name: /^Save \d{4} totals$/ });

    await main.getByRole("button", { name: /^Enter \d{4} totals$/ }).click();
    for (const label of ["Pre-tax", "Roth", "Employer match", "After-tax"]) {
      await expect(main.getByLabel(label, { exact: true })).toBeVisible();
    }
    await expect(save).toBeVisible();

    await main.getByRole("button", { name: "Cancel" }).click();
    await expect(save).not.toBeVisible();
  });
});

test.describe("net worth growth toggle", () => {
  test("toggling investment growth on renders the stacked growth band", async ({ page }) => {
    await page.goto("/networth");
    const toggle = page.getByLabel("Show investment growth");
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(toggle).toBeChecked();
    await expect(page.locator(".recharts-legend-item").filter({ hasText: "Contributed" })).toBeVisible();
    await expect(page.locator(".recharts-legend-item").filter({ hasText: "Market gains" })).toBeVisible();
  });
});
