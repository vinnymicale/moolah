import { expect, test } from "@playwright/test";

const PAGES = ["/", "/calendar", "/transactions", "/accounts", "/budgets", "/trends", "/networth", "/retirement"];

test("the content security policy doesn't block anything the app uses", async ({ page }) => {
  const blocked: string[] = [];
  page.on("console", (m) => {
    if (/content security policy/i.test(m.text())) blocked.push(`${page.url()}: ${m.text()}`);
  });
  for (const path of PAGES) {
    const res = await page.goto(path);
    expect(res?.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
    await expect(page.getByRole("main")).toBeVisible();
  }
  expect(blocked).toEqual([]);
});
