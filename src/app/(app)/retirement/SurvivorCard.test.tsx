/**
 * @vitest-environment jsdom
 */

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { input, person } from "@/lib/retirement-plan/fixtures";
import type { SurvivorCheck } from "@/lib/retirement-plan/survivor";
import type { SimInput } from "@/lib/retirement-plan/types";
import { SurvivorCard } from "./SurvivorCard";

afterEach(cleanup);

const checkOf = (sam: number[], alex: number[]): SurvivorCheck => ({
  moments: [
    { year: 2028, when: "next" },
    { year: 2040, when: "retirement" },
    { year: 2050, when: "later" },
  ],
  rows: [
    { personId: "sam", dies: "Sam", survives: "Alex", odds: sam },
    { personId: "alex", dies: "Alex", survives: "Sam", odds: alex },
  ],
});
const show = (check: SurvivorCheck, over: Partial<SimInput> = {}, canManage = true) =>
  render(
    <SurvivorCard
      check={check}
      input={input({
        planToAge: 95,
        filingStatus: "MARRIED_JOINT",
        people: [person({ id: "sam", name: "Sam" }), person({ id: "alex" })],
        ...over,
      })}
      canManage={canManage}
    />,
  );

it("lists the odds by who dies and when, and names the weakest one", () => {
  show(checkOf([61.9, 84.6, 96], [92, 90, 97]));
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
    "If this person dies",
    "Next year2028",
    "When you retire2040",
    "10 years later2050",
  ]);
  const row = screen.getByRole("row", { name: /^Sam/ });
  // 84.6% must not read as the 85% that counts as safe.
  expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["61%Not safe", "84%Not safe", "96%"]);
  expect(
    screen.getByText(
      "The weakest case: if Sam dies in 2028, the money lasts for Alex to 95 in 61% of simulated markets. 85% or more counts as safe.",
    ),
  ).toBeTruthy();
});

it("says so when every case is safe", () => {
  show(checkOf([85, 90, 96], [92, 90, 97]));
  expect(screen.getByText("In every case here, the money still lasts for the other person to 95 with safe odds.")).toBeTruthy();
  expect(screen.queryByText("Not safe")).toBeNull();
});

it("says what it assumes, and links the share only for someone who can change it", () => {
  show(checkOf([90, 90, 90], [90, 90, 90]));
  expect(screen.getByText(/spends 75% as much/).textContent).toMatch(/larger of your two Social Security benefits/);
  expect(screen.getByText(/Life insurance/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Plan settings" }).getAttribute("href")).toBe(
    "/retirement?tab=details#plan-settings",
  );
  cleanup();
  show(checkOf([90, 90, 90], [90, 90, 90]), { filingStatus: "SINGLE" }, false);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText(/don't file as married, so no survivor Social Security/)).toBeTruthy();
});

it("counts ten years from now once they've retired", () => {
  const check = checkOf([90, 90, 90], [90, 90, 90]);
  check.moments = [check.moments[0], check.moments[2]];
  check.rows.forEach((r) => r.odds.pop());
  show(check);
  expect(screen.getByRole("columnheader", { name: /In 10 years/ })).toBeTruthy();
});
