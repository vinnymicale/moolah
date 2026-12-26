import { test, expect, type Locator, type Page } from "@playwright/test";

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
    await expect(main.getByRole("heading", { name: "Retirement", exact: true })).toBeVisible();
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
    const survivor = main.getByRole("region", { name: "If one of you dies early" });
    await expect(survivor.getByRole("row", { name: /^Alex/ }).getByRole("cell")).toHaveText([/^\d+%/, /^\d+%/, /^\d+%/]);

    // The chart draws only after hydration, so by now a mismatch would have been logged.
    await expect(main.locator(".recharts-line")).toHaveCount(1);
    expect(problems.filter((p) => /hydrat|did not match|Minified React error/i.test(p))).toEqual([]);
  });

  test("shows the balance and contribution cards", async ({ page }) => {
    await page.goto("/retirement?tab=details");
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
    await page.goto("/retirement?tab=details");
    const people = page.getByRole("main").locator("#people");
    await expect(people.getByRole("heading", { name: "People" })).toBeVisible();
    await expect(people.getByRole("heading", { name: /Demo User/ })).toContainText("You");
    await expect(people.getByRole("heading", { name: "Alex" })).toBeVisible();
  });

  test("shows contribution limits once per person", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const limits = page.getByRole("main").locator(".card").filter({ hasText: /Contribution limits \(\d{4}\)/ });
    await expect(limits.getByRole("heading", { name: "Demo User" })).toHaveCount(1);
    await expect(limits.getByRole("heading", { name: "Alex" })).toHaveCount(1);
  });

  test("renders the remaining panels", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const main = page.getByRole("main");
    await expect(main.getByText("Growth, last 12 months")).toBeVisible();
    await expect(main.getByRole("heading", { name: /^Contributions counting toward/ })).toBeVisible();
    await expect(main.getByRole("heading", { name: "Plan settings" })).toBeVisible();
  });

  test("edits a person in one form", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const people = page.getByRole("main").locator("#people");
    await people.getByRole("button", { name: "Edit Alex" }).click();
    await expect(people.getByLabel("Name", { exact: true })).toHaveValue("Alex");
    await expect(people.getByLabel(/^Monthly benefit at full retirement age/)).toHaveValue("1900");
    await expect(people.getByRole("button", { name: "Save" })).toHaveCount(1);
    await people.getByRole("button", { name: "Cancel" }).click();
    await expect(people.getByRole("button", { name: "Save" })).toHaveCount(0);
  });

  test("fills in the usual Social Security cut when it is switched on", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const settings = page.getByRole("main").locator("#plan-settings");
    await settings.getByRole("button", { name: "Edit plan settings" }).click();
    await expect(settings.getByLabel("Cut (%)")).toHaveCount(0);
    await settings.getByLabel("Plan for a Social Security cut").check();
    await expect(settings.getByLabel("Cut (%)")).toHaveValue("22");
    await expect(settings.getByLabel("First year of the cut")).toHaveValue("2033");
  });

  test("lists the savings account as left out of the plan", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const accounts = page.getByRole("main").locator("#accounts");
    const savings = accounts.getByRole("heading", { name: "Emergency Savings" });
    await expect(savings).not.toBeVisible();
    await accounts.getByText(/^Left out \(\d+\)$/).click();
    await expect(savings).toBeVisible();
    await expect(accounts.getByText(/not your emergency fund/)).toBeVisible();
  });

  test("asks only for what each kind of account needs", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const accounts = page.getByRole("main").locator("#accounts");
    await accounts.getByRole("button", { name: "Edit 401(k) (Demo User)" }).click();
    const kind = accounts.getByLabel("Kind");
    const joint = accounts.getByLabel("Owner").locator("option", { hasText: "Joint" });
    await expect(kind).toHaveValue("K401");
    await expect(joint).toHaveCount(0);
    await expect(accounts.getByLabel("Contributed so far")).toHaveCount(0);

    await kind.selectOption("Roth IRA");
    await expect(accounts.getByLabel("Contributed so far")).toBeVisible();
    await kind.selectOption("457(b)");
    await expect(accounts.getByLabel("Contributed so far")).toHaveCount(0);
    await expect(accounts.getByLabel("Government employer")).toBeVisible();
    await kind.selectOption("Brokerage");
    await expect(accounts.getByLabel("Government employer")).toHaveCount(0);
    await expect(joint).toHaveCount(1);
  });

  test("shows and edits the employer match on its account", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const accounts = page.getByRole("main").locator("#accounts");
    await expect(accounts.getByText("100% of the first 3%, then 50% of the next 2% of salary")).toBeVisible();
    await accounts.getByRole("button", { name: "Edit match for 401(k) (Demo User)" }).click();
    const form = accounts.getByRole("form", { name: "Employer match for 401(k)" });
    await expect(form.getByLabel("Match (%)")).toHaveCount(2);
    await expect(form.getByLabel("Match (%)").first()).toHaveValue("100");
    await expect(form.getByLabel("Yearly cap (optional)")).toHaveValue("");
  });

  test("lists the pension under income and costs with dates", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const items = page.getByRole("main").locator("#dated-items");
    await expect(items.getByRole("heading", { name: "Income and costs with dates" })).toBeVisible();
    await expect(items.getByRole("heading", { name: "Pension" })).toBeVisible();
    await expect(items.getByText("$6,000 a year")).toBeVisible();
    await expect(items.getByText(/From when Alex turns 65, with no end\./)).toBeVisible();
  });

  test("suggests spending from transactions without saving it", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const settings = page.getByRole("main").locator("#plan-settings");
    await settings.getByRole("button", { name: "Edit plan settings" }).click();
    const spending = settings.getByLabel("Yearly spending in retirement");
    await expect(spending).toHaveValue("60000");
    await settings.getByRole("button", { name: "Suggest from my transactions" }).click();

    const picker = settings.getByRole("group", { name: "Spending from my transactions" });
    const total = async () =>
      Number((await picker.getByRole("status").textContent())!.replace(/\D/g, ""));
    const before = await total();
    // Lines are sorted by amount, so the first is big enough to move the rounded total.
    const largest = picker.getByRole("group", { name: "Counted" }).getByRole("checkbox").first();
    await expect(largest).toBeChecked();
    await largest.uncheck();
    await expect.poll(total).toBeLessThan(before);

    const after = await total();
    await picker.getByRole("button", { name: "Use this" }).click();
    await expect(spending).toHaveValue(String(after));
    await expect(picker).toHaveCount(0);
    await settings.getByRole("button", { name: "Cancel" }).click();
    await expect(settings.getByText("$60,000")).toBeVisible();
  });

  test("expands the YTD totals form with a box per source", async ({ page }) => {
    await page.goto("/retirement?tab=details");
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

  test("opens on the plan and keeps the details in their own tab", async ({ page }) => {
    await page.goto("/retirement");
    const main = page.getByRole("main");
    const tab = (name: string) => main.getByRole("link", { name, exact: true });
    await expect(tab("Plan")).toHaveAttribute("aria-current", "page");
    await expect(main.getByRole("heading", { name: "Plan settings" })).toHaveCount(0);

    await tab("Details").click();
    await expect(page).toHaveURL(/\/retirement\?tab=details$/);
    await expect(tab("Details")).toHaveAttribute("aria-current", "page");
    for (const name of [/^Contribution limits \(\d{4}\)/, /^Contributions counting toward/, "People", "Accounts", "Income and costs with dates", "Plan settings"]) {
      await expect(main.getByRole("heading", { name })).toBeVisible();
    }
    await expect(main.getByRole("heading", { name: /^You can both retire/ })).toHaveCount(0);
  });

  test("stays on Details when another tax year is chosen", async ({ page }) => {
    await page.goto("/retirement?tab=details");
    const main = page.getByRole("main");
    const year = main.getByLabel("Tax year");
    const earlier = await year.locator("option").last().getAttribute("value");
    await year.selectOption(earlier!);
    await expect(page).toHaveURL(new RegExp(`tab=details&year=${earlier}$`));
    await expect(main.getByRole("heading", { name: `Contribution limits (${earlier})` })).toBeVisible();
  });

  test("shows another year when its button is pressed, and saves nothing", async ({ page }) => {
    await page.goto("/retirement");
    const main = page.getByRole("main");
    const pressed = main.locator('button[aria-pressed="true"]');
    const ages = main.locator('[aria-live="polite"] p');
    await expect(main.locator(".recharts-line")).toHaveCount(1);
    await expect(pressed).toHaveCount(1);
    const firstName = (await pressed.getAttribute("aria-label"))!;
    const firstAges = (await ages.textContent())!;
    expect(firstName).toMatch(/^\d{4}, \d+% chance the money lasts$/);

    const year = Number(firstName.slice(0, 4)) + 1;
    const next = main.getByRole("button", { name: new RegExp(`^${year}, `) });
    await next.click();
    await expect(next).toHaveAttribute("aria-pressed", "true");
    await expect(pressed).toHaveCount(1);
    await expect(ages).toHaveText(new RegExp(`^If you retire in ${year}: ages `));
    await expect(main.getByRole("heading", { name: `Balance if you retire in ${year}` })).toBeVisible();

    await page.reload();
    await expect(pressed).toHaveAttribute("aria-label", firstName);
    await expect(ages).toHaveText(firstAges);
  });

  test("fits a phone, with six years to choose from", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/retirement");
    const main = page.getByRole("main");
    await expect(main.locator(".recharts-line")).toHaveCount(1);
    await expect(main.locator("button[aria-pressed]:visible")).toHaveCount(6);
    const spill = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(spill).toBeLessThanOrEqual(0);

    // The sidebar opens at this width and leaves the strip little more room than a phone.
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.getByRole("navigation").first()).toBeVisible();
    await expect(main.locator("button[aria-pressed]:visible")).toHaveCount(6);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(main.locator("button[aria-pressed]:visible")).toHaveCount(12);
  });

  test("gives each person a timeline with Medicare on it", async ({ page }) => {
    await page.goto("/retirement");
    const main = page.getByRole("main");
    for (const name of ["Demo User", "Alex"]) {
      const lanes = main.getByRole("group", { name, exact: true });
      await expect(lanes.getByText("Medicare", { exact: true })).toBeVisible();
      await expect(lanes.getByRole("listitem").filter({ hasText: /^Medicare, \d{4} to \d{4}$/ })).toHaveCount(1);
    }
  });

  test.describe("trying a scenario", () => {
    const parts = (page: Page) => {
      const main = page.getByRole("main");
      return {
        main,
        headline: main.locator('[aria-live="polite"] h2'),
        trigger: main.getByRole("button", { name: "Try a scenario" }),
        panel: main.getByRole("complementary", { name: "Try a scenario" }),
      };
    };
    const yearIn = async (headline: Locator) => Number((await headline.textContent())!.match(/\d{4}/)![0]);

    test("opens a panel that says the plan hasn't changed", async ({ page }) => {
      await page.goto("/retirement");
      const { trigger, panel } = parts(page);
      await trigger.click();
      await expect(panel.getByText("Trying a scenario. Your plan hasn't changed.")).toBeVisible();
    });

    test("spending less never means retiring later", async ({ page }) => {
      await page.goto("/retirement");
      const { main, headline, trigger, panel } = parts(page);
      const planned = await yearIn(headline);
      await trigger.click();
      await panel.getByRole("textbox", { name: "Yearly spending" }).fill("45,000");
      await expect(panel.getByRole("slider", { name: "Yearly spending" })).toHaveValue("45000");
      await expect(main.getByText(new RegExp(`^Your plan: you can both retire in ${planned}, \\d+%\\.$`))).toBeVisible();
      await expect.poll(() => yearIn(headline)).toBeLessThan(planned);
    });

    test("Reset brings the first headline back", async ({ page }) => {
      await page.goto("/retirement");
      const { headline, trigger, panel } = parts(page);
      const first = (await headline.textContent())!;
      await trigger.click();
      await panel.getByRole("textbox", { name: "Yearly spending" }).fill("45000");
      await expect(headline).not.toHaveText(first);
      await panel.getByRole("button", { name: "Reset" }).click();
      await expect(headline).toHaveText(first);
      await expect(panel).toBeVisible();
    });

    test("compares the saved scenarios with the plan, and opens one", async ({ page }) => {
      await page.goto("/retirement");
      const { main, headline, panel } = parts(page);
      const planned = await yearIn(headline);
      const row = (name: string) => main.getByRole("listitem").filter({ has: page.getByRole("button", { name, exact: true }) });
      await expect(main.getByText(new RegExp(`^Your plan: ${planned}, ages \\d+ and \\d+\\.$`))).toBeVisible();
      for (const name of ["Save $500 more a month", "Spend $5,000 less a year"]) {
        await expect(row(name)).toContainText(/\d{4}, ages \d+ and \d+\s*\d+ years? sooner than your plan/);
      }

      const compared = Number((await row("Spend $5,000 less a year").textContent())!.match(/(\d{4}), ages/)![1]);
      await main.getByRole("button", { name: "Spend $5,000 less a year", exact: true }).click();
      await expect(panel.getByRole("textbox", { name: "Yearly spending" })).toHaveValue("$55,000");
      await expect(panel.getByRole("textbox", { name: "Scenario name" })).toHaveValue("Spend $5,000 less a year");
      await expect.poll(() => yearIn(headline)).toBe(compared);
    });

    test("says what making a scenario the plan would change", async ({ page }) => {
      await page.goto("/retirement");
      const { main, panel } = parts(page);
      const dialog = main.getByRole("dialog", { name: "Make this the plan" });
      const open = async (name: string) => {
        await panel.getByLabel("Start from").selectOption(name);
        await panel.getByRole("button", { name: "Make this the plan" }).click();
      };
      await main.getByRole("button", { name: "Try a scenario" }).click();
      await open("Spend $5,000 less a year");
      await expect(dialog.getByRole("listitem")).toHaveText("Yearly spending: $60,000 to $55,000");

      // Escape closes the dialog, not the panel under it.
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(panel).toBeVisible();

      await open("Save $500 more a month");
      await expect(dialog.getByText("Nothing in this scenario would change your plan.")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Make this the plan" })).toHaveCount(0);
      await dialog.getByRole("link", { name: "change your contributions" }).click();
      await expect(page).toHaveURL(/\/retirement\?tab=details#contributions$/);
      await expect(main.locator("#contributions")).toBeInViewport();
    });

    test("keeps the changes when the demo can't make a scenario the plan", async ({ page }) => {
      await page.goto("/retirement");
      const { main, trigger, panel } = parts(page);
      const dialog = main.getByRole("dialog", { name: "Make this the plan" });
      await trigger.click();
      await panel.getByRole("textbox", { name: "Yearly spending" }).fill("45000");
      await panel.getByRole("button", { name: "Make this the plan" }).click();
      await dialog.getByRole("button", { name: "Make this the plan" }).click();
      await expect(dialog.getByText("This is a demo, so nothing is saved.")).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(panel.getByRole("textbox", { name: "Yearly spending" })).toHaveValue("$45,000");
    });

    test("asks before discarding changes, which the demo doesn't save", async ({ page }) => {
      await page.goto("/retirement");
      const { main, trigger, panel } = parts(page);
      const ask = main.getByRole("dialog", { name: "Discard unsaved changes?" });
      const spending = panel.getByRole("textbox", { name: "Yearly spending" });
      const saved = main.getByRole("button", { name: "Spend $5,000 less a year", exact: true });
      await trigger.click();
      await spending.fill("45000");
      await panel.getByRole("textbox", { name: "Scenario name" }).fill("Mine");
      await panel.getByRole("button", { name: "Save", exact: true }).click();
      await expect(panel.getByText("This is a demo, so nothing is saved.")).toBeVisible();

      await saved.click();
      await ask.getByRole("button", { name: "Keep editing" }).click();
      await expect(spending).toHaveValue("$45,000");
      await expect(panel.getByRole("textbox", { name: "Scenario name" })).toHaveValue("Mine");
      await saved.click();
      await ask.getByRole("button", { name: "Discard" }).click();
      await expect(ask).toHaveCount(0);
      await expect(spending).toHaveValue("$55,000");
    });

    test("Escape in the command palette leaves the panel open", async ({ page }) => {
      await page.goto("/retirement");
      const { trigger, panel } = parts(page);
      await trigger.click();
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "Search and actions" });
      // It listens from its search box, which takes focus a moment after it appears.
      await expect(palette.getByRole("textbox")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(palette).toHaveCount(0);
      await expect(panel).toBeVisible();
    });

    test("Escape closes the panel and returns focus", async ({ page }) => {
      await page.goto("/retirement");
      const { trigger, panel } = parts(page);
      await trigger.click();
      await panel.getByRole("slider", { name: "Expected return" }).focus();
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });

    test("leaves the headline in view above the sheet on a phone", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/retirement");
      const { headline, trigger, panel } = parts(page);
      await trigger.click();
      await expect(panel).toBeVisible();
      const topBar = (await page.getByRole("banner").boundingBox())!;
      await expect(async () => {
        const text = (await headline.boundingBox())!;
        const sheet = (await panel.boundingBox())!;
        expect(sheet.height).toBeLessThanOrEqual(844 * 0.55 + 1);
        expect(text.y).toBeGreaterThanOrEqual(topBar.y + topBar.height);
        expect(text.y + text.height).toBeLessThanOrEqual(sheet.y);
      }).toPass();
    });
  });
});

test.describe("net worth growth toggle", () => {
  test("toggling investment growth on renders the stacked growth band", async ({ page }) => {
    await page.goto("/networth");
    const toggle = page.getByRole("main").getByLabel("Show investment growth");
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(toggle).toBeChecked();
    await expect(page.getByRole("main").locator(".recharts-legend-item").filter({ hasText: "Contributed" })).toBeVisible();
    await expect(page.getByRole("main").locator(".recharts-legend-item").filter({ hasText: "Market gains" })).toBeVisible();
  });
});
