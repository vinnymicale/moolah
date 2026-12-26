import { describe, expect, it } from "vitest";
import type { AccountKind } from "./account-kinds";
import { buildContributions, type OwnedSchedule, type PlanAccount } from "./contributions";

const person = (birthYear = 1990, hsaFamily = false) => ({
  id: "p1",
  birthYear,
  salary: 100_000,
  salaryGrowthRate: 0,
  hsaFamily,
});

const account = (id: string, kind: AccountKind, ownerId: string | null = "p1"): PlanAccount => ({
  id,
  ownerId,
  kind,
});

const schedule = (over: Partial<OwnedSchedule> & { financialAccountId: string }): OwnedSchedule => ({
  amount: 500,
  source: "EMPLOYEE_PRETAX",
  frequency: "MONTHLY",
  interval: 1,
  startDate: new Date("2026-01-01T00:00:00Z"),
  endDate: null,
  dayOfMonth: 1,
  weekday: null,
  basis: "AMOUNT",
  percentOfSalary: null,
  ...over,
});

const yearly = (financialAccountId: string, total: number, over: Partial<OwnedSchedule> = {}) =>
  schedule({ financialAccountId, amount: total / 12, ...over });

function build(
  accounts: PlanAccount[],
  schedules: OwnedSchedule[],
  { todayISO = "2027-01-01", birthYear = 1990, hsaFamily = false, matches = [] as Parameters<typeof buildContributions>[0]["matches"] } = {},
) {
  const out = buildContributions({
    todayISO,
    years: 3,
    people: [person(birthYear, hsaFamily)],
    accounts,
    schedules,
    matches,
  });
  return { ...out, p1: out.byPerson.get("p1")! };
}

const before = { todayISO: "2026-12-31" };

describe("buildContributions: schedules", () => {
  it("starts the day after today", () => {
    const { p1 } = build([account("a", "K401")], [schedule({ financialAccountId: "a" })], before);
    expect(p1.ownContributions).toEqual([0, 6_000, 6_000]);
    expect(p1.pretaxContributions).toEqual([0, 6_000, 6_000]);
  });

  it("matches a percent-of-salary deferral", () => {
    const { p1 } = build(
      [account("a", "K401")],
      [schedule({ financialAccountId: "a", basis: "PERCENT_OF_SALARY", percentOfSalary: 6 })],
      { ...before, matches: [{ accountId: "a", tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }], annualCap: null }] },
    );
    expect(p1.ownContributions[1]).toBeCloseTo(6_000);
    expect(p1.employerContributions[1]).toBeCloseTo(3_000);
  });

  it("does not match deferrals into another account", () => {
    const { p1 } = build(
      [account("a", "K401"), account("r", "ROTH_IRA")],
      [schedule({ financialAccountId: "r", source: "EMPLOYEE_ROTH" })],
      { matches: [{ accountId: "a", tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }], annualCap: null }] },
    );
    expect(p1.employerContributions[1]).toBe(0);
  });

  it("stops at the schedule's end date", () => {
    const { p1 } = build(
      [account("a", "K401")],
      [schedule({ financialAccountId: "a", endDate: new Date("2027-06-30T00:00:00Z") })],
      before,
    );
    expect(p1.ownContributions).toEqual([0, 3_000, 0]);
  });

  it("puts an ownerless account in joint", () => {
    const out = build([account("b", "BROKERAGE", null)], [schedule({ financialAccountId: "b" })], before);
    expect(out.joint).toEqual([0, 6_000, 6_000]);
    expect(out.p1.ownContributions).toEqual([0, 0, 0]);
  });

  it("sorts employer money from own, and drops rollovers and unknown accounts", () => {
    const out = build(
      [account("a", "K401")],
      [
        schedule({ financialAccountId: "a", source: "EMPLOYER_MATCH" }),
        schedule({ financialAccountId: "a", source: "ROLLOVER" }),
        schedule({ financialAccountId: "gone" }),
      ],
    );
    expect(out.p1.employerContributions[1]).toBe(6_000);
    expect(out.p1.ownContributions[1]).toBe(0);
    expect(out.joint[1]).toBe(0);
  });
});

describe("buildContributions: limits", () => {
  it.each([
    [1990, 25_500],
    [1975, 34_000],
    [1967, 37_250],
  ])("caps a 40%% deferral for someone born %i at %i", (birthYear, cap) => {
    const out = build(
      [account("a", "K401")],
      [schedule({ financialAccountId: "a", basis: "PERCENT_OF_SALARY", percentOfSalary: 40 })],
      { birthYear },
    );
    expect(out.p1.ownContributions[1]).toBeCloseTo(cap);
  });

  it("shares one cap across two 401(k)s", () => {
    const out = build([account("a", "K401"), account("b", "K401")], [yearly("a", 20_000), yearly("b", 20_000)]);
    expect(out.p1.ownContributions[1]).toBeCloseTo(25_500);
    expect(out.capped).toEqual([{ personId: "p1", group: "deferral" }]);
  });

  it("gives a 457(b) its own cap", () => {
    const out = build([account("a", "K401"), account("b", "K457B")], [yearly("a", 30_000), yearly("b", 30_000)]);
    expect(out.p1.ownContributions[1]).toBeCloseTo(51_000);
    expect(out.capped).toEqual([
      { personId: "p1", group: "deferral" },
      { personId: "p1", group: "deferral457" },
    ]);
  });

  it("caps IRA and HSA money", () => {
    expect(build([account("i", "ROTH_IRA")], [yearly("i", 12_000)]).p1.ownContributions[1]).toBeCloseTo(7_500);
    expect(build([account("h", "HSA")], [yearly("h", 12_000)]).p1.ownContributions[1]).toBeCloseTo(4_500);
    const family = build([account("h", "HSA")], [yearly("h", 12_000)], { hsaFamily: true });
    expect(family.p1.ownContributions[1]).toBeCloseTo(9_000);
  });

  it("counts employer HSA money toward the HSA cap", () => {
    const out = build(
      [account("h", "HSA")],
      [yearly("h", 3_000), yearly("h", 3_000, { source: "EMPLOYER_MATCH" })],
    );
    expect(out.p1.ownContributions[1]).toBeCloseTo(2_250);
    expect(out.p1.employerContributions[1]).toBeCloseTo(2_250);
  });

  it("keeps the pre-tax share when scaling down", () => {
    const out = build(
      [account("a", "K401")],
      [yearly("a", 15_000), yearly("a", 15_000, { source: "EMPLOYEE_ROTH" })],
    );
    expect(out.p1.ownContributions[1]).toBeCloseTo(25_500);
    expect(out.p1.pretaxContributions[1]).toBeCloseTo(12_750);
  });

  it("lets after-tax money past the deferral cap, then trims employer money at total additions", () => {
    const out = build(
      [account("a", "K401")],
      [
        yearly("a", 25_500),
        yearly("a", 40_000, { source: "AFTER_TAX" }),
        yearly("a", 20_000, { source: "EMPLOYER_MATCH" }),
      ],
    );
    // 2027 total additions limit is 75,000.
    expect(out.p1.ownContributions[1]).toBeCloseTo(65_500);
    expect(out.p1.employerContributions[1]).toBeCloseTo(9_500);
    expect(out.capped).toEqual([{ personId: "p1", group: "employer" }]);
  });

  it("does not cap ownerless money", () => {
    const out = build([account("a", "K401", null)], [yearly("a", 40_000)]);
    expect(out.joint[1]).toBeCloseTo(40_000);
    expect(out.capped).toEqual([]);
  });
});

describe("buildContributions: households and part years", () => {
  const match3 = (accountId: string) => ({
    accountId,
    tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }],
    annualCap: null,
  });
  const household = (
    people: ReturnType<typeof person>[],
    accounts: PlanAccount[],
    schedules: OwnedSchedule[],
    years = 3,
  ) => buildContributions({ todayISO: "2027-01-01", years, people, accounts, schedules, matches: [] });
  const second = (birthYear = 1990, hsaFamily = false) => ({ ...person(birthYear, hsaFamily), id: "p2" });

  it("caps each person on their own", () => {
    const out = household(
      [person(1990), second(1975)],
      [account("a", "K401"), account("b", "K401", "p2")],
      [yearly("a", 40_000), yearly("b", 40_000)],
    );
    expect(out.byPerson.get("p1")!.ownContributions[1]).toBeCloseTo(25_500);
    expect(out.byPerson.get("p2")!.ownContributions[1]).toBeCloseTo(34_000);
    expect(out.capped).toEqual([
      { personId: "p1", group: "deferral" },
      { personId: "p2", group: "deferral" },
    ]);
  });

  it("raises the cap the year someone turns 50", () => {
    const out = household([person(1980)], [account("a", "K401")], [yearly("a", 40_000)], 5);
    const own = out.byPerson.get("p1")!.ownContributions;
    expect(own[1]).toBeCloseTo(25_500);
    expect(own[2]).toBeCloseTo(25_500);
    expect(own[3]).toBeCloseTo(34_000);
    expect(own[4]).toBeCloseTo(34_000);
  });

  it("picks up a schedule that starts mid-year", () => {
    const out = build(
      [account("a", "K401")],
      [schedule({ financialAccountId: "a", amount: 1_000, startDate: new Date("2027-07-01T00:00:00Z") })],
    );
    expect(out.p1.ownContributions).toEqual([6_000, 12_000, 12_000]);
  });

  it("prorates the cap for the rest of the current year", () => {
    const out = build([account("a", "K401")], [yearly("a", 40_000)], { todayISO: "2027-07-01" });
    expect(Math.abs(out.p1.ownContributions[0] - 12_750)).toBeLessThan(100);
    expect(out.p1.ownContributions[1]).toBeCloseTo(25_500);
  });

  it("shares one family HSA limit between two people", () => {
    const out = household(
      [person(1990, true), second(1990, true)],
      [account("h", "HSA"), account("i", "HSA", "p2")],
      [yearly("h", 9_000), yearly("i", 9_000)],
    );
    expect(out.byPerson.get("p1")!.ownContributions[1]).toBeCloseTo(4_500);
    expect(out.byPerson.get("p2")!.ownContributions[1]).toBeCloseTo(4_500);
  });

  it("adds each person's own HSA catch-up on top of the shared family limit", () => {
    const out = household(
      [person(1970, true), second(1990, true)],
      [account("h", "HSA"), account("i", "HSA", "p2")],
      [yearly("h", 10_000), yearly("i", 9_000)],
    );
    expect(out.byPerson.get("p1")!.ownContributions[1]).toBeCloseTo(5_500);
    expect(out.byPerson.get("p2")!.ownContributions[1]).toBeCloseTo(4_500);
  });

  it("counts a match into an HSA toward the HSA cap", () => {
    const out = build([account("h", "HSA")], [yearly("h", 4_500)], { matches: [match3("h")] });
    const total = out.p1.ownContributions[1] + out.p1.employerContributions[1];
    expect(total).toBeCloseTo(4_500);
  });

  it("keeps a 457(b) outside the total additions limit", () => {
    const out = build(
      [account("a", "K401"), account("b", "K457B")],
      [yearly("a", 25_500), yearly("a", 30_000, { source: "EMPLOYER_MATCH" }), yearly("b", 25_500)],
    );
    expect(out.p1.ownContributions[1] + out.p1.employerContributions[1]).toBeCloseTo(81_000);
  });

  it("holds a 457(b)'s own and employer money to its limit, employer first", () => {
    const out = build(
      [account("b", "K457B")],
      [yearly("b", 20_000), yearly("b", 10_000, { source: "EMPLOYER_MATCH" })],
    );
    expect(out.p1.ownContributions[1]).toBeCloseTo(20_000);
    expect(out.p1.employerContributions[1]).toBeCloseTo(5_500);
    expect(out.capped).toEqual([{ personId: "p1", group: "deferral457" }]);
  });

  it("holds SIMPLE and 401(k) deferrals to one elective limit, trimming the 401(k)", () => {
    const out = build([account("s", "SIMPLE_IRA"), account("a", "K401")], [yearly("s", 20_000), yearly("a", 20_000)]);
    expect(out.p1.ownContributions[1]).toBeCloseTo(25_500);
    expect(out.capped).toEqual([
      { personId: "p1", group: "deferral" },
      { personId: "p1", group: "simple" },
    ]);
  });

  it.each([
    [25_500, 75_000],
    [30_000, 79_500],
  ])("with %i deferred at 52, allows %i of total additions", (deferred, total) => {
    const out = build(
      [account("a", "K401")],
      [yearly("a", deferred), yearly("a", 60_000, { source: "EMPLOYER_MATCH" })],
      { birthYear: 1976 },
    );
    expect(out.p1.ownContributions[1] + out.p1.employerContributions[1]).toBeCloseTo(total);
  });
});
