// Recapture the README screenshots against the demo build.
//
// Committed screenshots must come from demo data only, never a real account.
// Run a demo-mode server first (DEMO_MODE=true AUTH_BYPASS=false npm start)
// against a database seeded with the demo user, then: `tsx scripts/screenshots.ts`.
// Writes PNGs into docs/screenshots/ using the same names the README references.
// Pages that render a read-only demo placeholder (e.g. /settings) get dropped
// from the set rather than captured another way.

import { chromium, type Page } from "playwright";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const BASE = process.env.SHOT_BASE_URL ?? "http://localhost:3000";
const OUT = path.join(process.cwd(), "docs", "screenshots");
const VIEWPORT = { width: 1440, height: 900 };

async function dismissWelcome(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Welcome to the Moolah demo" });
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("button", { name: "Close" }).click();
    await dialog.waitFor({ state: "hidden" }).catch(() => {});
  }
}

async function setTheme(page: Page, dark: boolean) {
  const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  if (isDark !== dark) {
    await page.getByRole("button", { name: "Toggle theme" }).click();
    await page.waitForFunction(
      (want) => document.documentElement.classList.contains("dark") === want,
      dark,
    );
  }
}

// Charts can still be drawing when the network goes quiet, so keep looking
// until nothing on the page has moved for a second.
async function settledShot(page: Page): Promise<Buffer> {
  let last = await page.screenshot({ fullPage: true });
  let still = 0;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(250);
    const next = await page.screenshot({ fullPage: true });
    still = next.equals(last) ? still + 1 : 0;
    if (still === 4) return next;
    last = next;
  }
  throw new Error(`${page.url()} never stopped moving`);
}

async function shot(page: Page, route: string, file: string) {
  await page.goto(`${BASE}${route}`, { waitUntil: "networkidle" });
  await dismissWelcome(page);
  await writeFile(path.join(OUT, file), await settledShot(page));
  console.log(`captured ${file}`);
}

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, reducedMotion: "reduce" });

  // Prime: load dashboard, dismiss the welcome modal, force light theme.
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await dismissWelcome(page);
  await setTheme(page, false);

  await shot(page, "/", "dashboard.png");
  await shot(page, "/calendar", "calendar.png");
  await shot(page, "/transactions", "transactions.png");
  await shot(page, "/recurring", "recurring.png");
  await shot(page, "/budgets", "budgets.png");
  await shot(page, "/goals", "goals.png");
  await shot(page, "/debt", "debt.png");
  await shot(page, "/retirement", "retirement.png");
  await shot(page, "/accounts", "accounts.png");
  await shot(page, "/networth", "networth.png");
  await shot(page, "/trends", "trends.png");
  await shot(page, "/categories", "categories.png");
  await shot(page, "/settings", "settings.png");

  // Dark-mode dashboard.
  await setTheme(page, true);
  await shot(page, "/", "dashboard-dark.png");

  await browser.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
