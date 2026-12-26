// Query-layer tests: these cover the assembly logic (which accounts count,
// how monthly contribution is normalised, what happens with no plan) by
// stubbing prisma and the snapshot history.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    retirementPlan: { findUnique: vi.fn() },
    financialAccount: { findMany: vi.fn() },
    contribution: { findMany: vi.fn() },
    contributionSchedule: { findMany: vi.fn() },
    employerMatch: { findMany: vi.fn() },
    retirementPerson: { findMany: vi.fn() },
    accountSnapshot: { findMany: vi.fn() },
    ytdContribution: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/snapshots", () => ({ getNetWorthHistory: vi.fn() }));
vi.mock("@/lib/retirement-plan/convert", () => ({ ensurePeople: vi.fn() }));

import { getRetirementPageData } from "./retirement";
import { prisma } from "@/lib/prisma";
import { ensurePeople } from "@/lib/retirement-plan/convert";

const plan = vi.mocked(prisma.retirementPlan);
const account = vi.mocked(prisma.financialAccount);
const contribution = vi.mocked(prisma.contribution);
const schedule = vi.mocked(prisma.contributionSchedule);
const match = vi.mocked(prisma.employerMatch);
const person = vi.mocked(prisma.retirementPerson);
const snapshot = vi.mocked(prisma.accountSnapshot);
const ytd = vi.mocked(prisma.ytdContribution);

const TODAY = "2026-01-01";

const planRow = {
  id: "p1",
  householdId: "u1",
  birthYear: 1990,
  targetRetirementAge: 65,
  expectedReturn: "7",
  inflationRate: "3",
  incomeReplacementRatio: "80",
  safeWithdrawalRate: "4",
  expectedSocialSecurityMonthly: "0",
  currentAnnualSalary: "100000",
  salaryGrowthRate: "0",
  filingStatus: "SINGLE",
  annualSpending: null,
  completedAt: new Date("2026-01-01T00:00:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  plan.findUnique.mockResolvedValue(null);
  account.findMany.mockResolvedValue([]);
  contribution.findMany.mockResolvedValue([]);
  schedule.findMany.mockResolvedValue([]);
  match.findMany.mockResolvedValue([]);
  person.findMany.mockResolvedValue([]);
  snapshot.findMany.mockResolvedValue([]);
  ytd.findMany.mockResolvedValue([]);
});

describe("getRetirementPageData", () => {
  it("reports no plan when the wizard has not been completed", async () => {
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.hasPlan).toBe(false);
    expect(data.projection).toBeNull();
  });

  it("treats an incomplete plan row as no plan", async () => {
    plan.findUnique.mockResolvedValue({ ...planRow, completedAt: null } as never);
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.hasPlan).toBe(false);
  });

  it("reports no accounts when the user has none of the right type", async () => {
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.hasAccounts).toBe(false);
  });

  it("sums balances across retirement and investment accounts", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "100000", color: "#000" },
      { id: "a2", name: "Brokerage", type: "INVESTMENT", currentBalance: "50000", color: "#111" },
    ] as never);
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.totalBalance).toBe(150_000);
    expect(data.hasAccounts).toBe(true);
  });

  it("produces a projection and target once a plan exists", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "100000", color: "#000" },
    ] as never);
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.projection).not.toBeNull();
    expect(data.target).not.toBeNull();
    expect(data.target!.target).toBe(2_000_000);
  });

  it("normalises schedule amounts to a monthly contribution figure", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "0", color: "#000" },
    ] as never);
    schedule.findMany.mockResolvedValue([
      {
        id: "s1",
        financialAccountId: "a1",
        amount: "500",
        source: "EMPLOYEE_PRETAX",
        frequency: "BIWEEKLY",
        interval: 1,
        startDate: new Date("2020-01-01T00:00:00.000Z"),
        endDate: null,
        dayOfMonth: null,
        weekday: 5,
      },
    ] as never);
    const data = await getRetirementPageData("u1", TODAY);
    // $500 biweekly is 26 payments a year: 500 * 26 / 12 = 1083.333..., rounded to cents.
    expect(data.currentMonthlyContribution).toBe(1_083.33);
  });

  describe("schedules that are not running today", () => {
    const scheduleRow = {
      id: "s1",
      financialAccountId: "a1",
      basis: "AMOUNT",
      amount: "500",
      percentOfSalary: null,
      source: "EMPLOYEE_PRETAX",
      frequency: "BIWEEKLY",
      interval: 1,
      startDate: new Date("2020-01-01T00:00:00.000Z"),
      endDate: null,
      dayOfMonth: null,
      weekday: 5,
    };

    beforeEach(() => {
      plan.findUnique.mockResolvedValue(planRow as never);
      account.findMany.mockResolvedValue([
        { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "0", color: "#000" },
      ] as never);
    });

    it("ignores one that has not started yet", async () => {
      schedule.findMany.mockResolvedValue([
        { ...scheduleRow, startDate: new Date("2027-06-01T00:00:00.000Z") },
      ] as never);
      const data = await getRetirementPageData("u1", TODAY);
      expect(data.currentMonthlyContribution).toBe(0);
      expect(data.contributionSchedules).toHaveLength(0);
    });

    it("ignores one that has already ended", async () => {
      schedule.findMany.mockResolvedValue([
        { ...scheduleRow, endDate: new Date("2025-06-01T00:00:00.000Z") },
      ] as never);
      const data = await getRetirementPageData("u1", TODAY);
      expect(data.currentMonthlyContribution).toBe(0);
      expect(data.contributionSchedules).toHaveLength(0);
    });

    it("counts one ending today, since today's payment still lands", async () => {
      schedule.findMany.mockResolvedValue([
        { ...scheduleRow, endDate: new Date("2026-01-01T00:00:00.000Z") },
      ] as never);
      const data = await getRetirementPageData("u1", TODAY);
      expect(data.currentMonthlyContribution).toBe(1_083.33);
    });

    it("still projects a schedule that starts later, even though it is not current", async () => {
      schedule.findMany.mockResolvedValue([
        { ...scheduleRow, startDate: new Date("2027-06-01T00:00:00.000Z") },
      ] as never);
      const later = await getRetirementPageData("u1", TODAY);
      schedule.findMany.mockResolvedValue([]);
      const none = await getRetirementPageData("u1", TODAY);
      // Not in today's figures, but the future deposits still compound.
      expect(later.currentMonthlyContribution).toBe(0);
      expect(later.projection!.finalBalance).toBeGreaterThan(none.projection!.finalBalance);
    });

    it("leaves the deferral rate off the match when the schedule has ended", async () => {
      schedule.findMany.mockResolvedValue([
        { ...scheduleRow, endDate: new Date("2025-06-01T00:00:00.000Z") },
      ] as never);
      match.findMany.mockResolvedValue([{
        id: "m1",
        householdId: "u1",
        financialAccountId: "a1",
        tiers: [{ matchPercent: 100, upToPercentOfSalary: 6 }],
        annualCap: null,
      }] as never);
      const data = await getRetirementPageData("u1", TODAY);
      expect(data.currentMonthlyEmployerMatch).toBe(0);
    });
  });

  it("drives the limit bars off hand-entered YTD totals when they exist", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "0", color: "#000" },
    ] as never);
    contribution.findMany.mockResolvedValue([
      {
        id: "c1",
        financialAccountId: "a1",
        date: new Date("2026-02-01T00:00:00.000Z"),
        amount: "1000",
        source: "EMPLOYEE_PRETAX",
        note: null,
        financialAccount: { name: "401k" },
      },
    ] as never);
    ytd.findMany.mockResolvedValue([
      { year: 2026, financialAccountId: "a1", source: "EMPLOYEE_PRETAX", amount: "18000" },
    ] as never);

    const data = await getRetirementPageData("u1", TODAY);
    // The $1,000 logged contribution is replaced, not added to.
    expect(data.people[0].limits.electiveDeferral.used).toBe(18_000);
    expect(data.people[0].limits.usesYtdOverride).toBe(true);
    expect(data.ytdContributions).toEqual([
      { financialAccountId: "a1", source: "EMPLOYEE_PRETAX", amount: 18_000 },
    ]);
    expect(data.currentTaxYear).toBe(2026);
  });

  it("falls back to logged contributions when no YTD totals are entered", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "0", color: "#000" },
    ] as never);
    contribution.findMany.mockResolvedValue([
      {
        id: "c1",
        financialAccountId: "a1",
        date: new Date("2026-02-01T00:00:00.000Z"),
        amount: "1000",
        source: "EMPLOYEE_PRETAX",
        note: null,
        financialAccount: { name: "401k" },
      },
    ] as never);

    const data = await getRetirementPageData("u1", TODAY);
    expect(data.people[0].limits.electiveDeferral.used).toBe(1_000);
    expect(data.people[0].limits.usesYtdOverride).toBe(false);
  });

  it("computes a Coast FIRE projection alongside the contributing one", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "100000", color: "#000" },
    ] as never);
    schedule.findMany.mockResolvedValue([
      {
        id: "s1",
        financialAccountId: "a1",
        amount: "1000",
        source: "EMPLOYEE_PRETAX",
        frequency: "MONTHLY",
        interval: 1,
        startDate: new Date("2020-01-01T00:00:00.000Z"),
        endDate: null,
        dayOfMonth: 1,
        weekday: null,
      },
    ] as never);
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.coastProjection!.finalBalance).toBeLessThan(data.projection!.finalBalance);
    expect(data.coastProjection!.totalContributed).toBe(0);
  });

  it("attributes growth against a start balance covering only retirement accounts", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "100000", color: "#000" },
      { id: "a2", name: "Brokerage", type: "INVESTMENT", currentBalance: "20000", color: "#111" },
    ] as never);
    // Newest-first, as the query orders them: the later row for a1 is ignored.
    snapshot.findMany.mockResolvedValue([
      { accountId: "a1", balance: "90000" },
      { accountId: "a2", balance: "18000" },
      { accountId: "a1", balance: "70000" },
    ] as never);

    const data = await getRetirementPageData("u1", TODAY);

    // A whole-portfolio start balance would have dragged non-retirement assets
    // into the subtraction; 120000 - 108000 is the retirement-only delta.
    expect(data.growth!.marketReturn).toBe(12_000);
    const where = snapshot.findMany.mock.calls[0][0]!.where as {
      accountId: { in: string[] };
    };
    expect(where.accountId.in).toEqual(["a1", "a2"]);
  });

  it("earns an employer match on elective deferrals and compounds it", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "0", color: "#000" },
    ] as never);
    schedule.findMany.mockResolvedValue([
      {
        id: "s1",
        financialAccountId: "a1",
        amount: "1000",
        source: "EMPLOYEE_PRETAX",
        frequency: "MONTHLY",
        interval: 1,
        startDate: new Date("2020-01-01T00:00:00.000Z"),
        endDate: null,
        dayOfMonth: 1,
        weekday: null,
      },
    ] as never);
    match.findMany.mockResolvedValue([{
      id: "m1",
      householdId: "u1",
      financialAccountId: "a1",
      tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }],
      annualCap: null,
    }] as never);

    const data = await getRetirementPageData("u1", TODAY);

    // $12k/yr deferral clears the 3%-of-$100k tier, so the match is the full
    // $3000/yr: $250/month on top of the user's own $1000.
    expect(data.currentMonthlyContribution).toBe(1_000);
    expect(data.currentMonthlyEmployerMatch).toBe(250);
    expect(data.employerMatches).toEqual([{
      financialAccountId: "a1",
      tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }],
      annualCap: null,
    }]);
    // Required-savings compares against the combined pace, not the user's alone.
    expect(data.requiredSavings!.currentMonthly).toBe(1_250);
    // The projection runs to age 65, contributing the combined $1250/month the
    // whole way rather than the user's $1000, so the match compounds too.
    expect(data.projection!.totalContributed).toBe(435_000);
  });

  it("grows the match as real salary rises", async () => {
    plan.findUnique.mockResolvedValue({ ...planRow, salaryGrowthRate: "2" } as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "0", color: "#000" },
    ] as never);
    schedule.findMany.mockResolvedValue([
      {
        id: "s1",
        financialAccountId: "a1",
        amount: "1000",
        source: "EMPLOYEE_PRETAX",
        frequency: "MONTHLY",
        interval: 1,
        startDate: new Date("2020-01-01T00:00:00.000Z"),
        endDate: null,
        dayOfMonth: 1,
        weekday: null,
      },
    ] as never);
    match.findMany.mockResolvedValue([{
      id: "m1",
      householdId: "u1",
      financialAccountId: "a1",
      tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }],
      annualCap: null,
    }] as never);

    const data = await getRetirementPageData("u1", TODAY);

    // Today's match is unchanged - growth is a projection input, not a restatement
    // of what's landing this month.
    expect(data.currentMonthlyEmployerMatch).toBe(250);
    // At 2% real growth the match steps up each year, so the horizon contributes
    // more than the $435,000 the same setup yields at a flat salary.
    expect(data.projection!.totalContributed).toBeGreaterThan(435_000);
  });

  it("does not match after-tax or rollover money", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "0", color: "#000" },
    ] as never);
    schedule.findMany.mockResolvedValue([
      {
        id: "s1",
        financialAccountId: "a1",
        amount: "1000",
        source: "AFTER_TAX",
        frequency: "MONTHLY",
        interval: 1,
        startDate: new Date("2020-01-01T00:00:00.000Z"),
        endDate: null,
        dayOfMonth: 1,
        weekday: null,
      },
    ] as never);
    match.findMany.mockResolvedValue([{
      id: "m1",
      householdId: "u1",
      financialAccountId: "a1",
      tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }],
      annualCap: null,
    }] as never);

    const data = await getRetirementPageData("u1", TODAY);

    expect(data.currentMonthlyContribution).toBe(1_000);
    expect(data.currentMonthlyEmployerMatch).toBe(0);
  });

  it("reports no match when none is configured", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "0", color: "#000" },
    ] as never);
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.currentMonthlyEmployerMatch).toBe(0);
    expect(data.employerMatches).toEqual([]);
  });

  it("skips growth attribution when no snapshot predates the lookback window", async () => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([
      { id: "a1", name: "401k", type: "RETIREMENT", currentBalance: "100000", color: "#000" },
    ] as never);
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.growth).toBeNull();
  });
});

describe("getRetirementPageData tax year selection", () => {
  const accountRow = {
    id: "a1",
    name: "401k",
    type: "RETIREMENT",
    currentBalance: "0",
    color: "#000",
  };

  function contributionRow(id: string, dateISO: string, amount: string, taxYear: number | null) {
    return {
      id,
      financialAccountId: "a1",
      date: new Date(`${dateISO}T00:00:00.000Z`),
      amount,
      source: "EMPLOYEE_PRETAX",
      taxYear,
      note: null,
      financialAccount: { name: "401k" },
    };
  }

  beforeEach(() => {
    plan.findUnique.mockResolvedValue(planRow as never);
    account.findMany.mockResolvedValue([accountRow] as never);
  });

  it("defaults to the current year when none is selected", async () => {
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.currentTaxYear).toBe(2026);
  });

  it("reports limits for the selected past year", async () => {
    contribution.findMany.mockResolvedValue([
      contributionRow("c1", "2025-06-01", "5000", null),
      contributionRow("c2", "2026-06-01", "1000", null),
    ] as never);
    const data = await getRetirementPageData("u1", TODAY, 2025);
    expect(data.currentTaxYear).toBe(2025);
    expect(data.people[0].limits.electiveDeferral.used).toBe(5_000);
  });

  it("scopes the contribution log to the selected year", async () => {
    contribution.findMany.mockResolvedValue([
      contributionRow("c1", "2025-06-01", "5000", null),
      contributionRow("c2", "2026-06-01", "1000", null),
    ] as never);
    const data = await getRetirementPageData("u1", TODAY, 2025);
    expect(data.recentContributions.map((c) => c.id)).toEqual(["c1"]);
  });

  it("files a backdated deposit under its designated year, not its deposit year", async () => {
    contribution.findMany.mockResolvedValue([
      contributionRow("c1", "2026-03-01", "6000", 2025),
    ] as never);
    const forPrior = await getRetirementPageData("u1", TODAY, 2025);
    expect(forPrior.recentContributions.map((c) => c.id)).toEqual(["c1"]);
    expect(forPrior.people[0].limits.ira.used).toBe(0);

    const forCurrent = await getRetirementPageData("u1", TODAY, 2026);
    expect(forCurrent.recentContributions).toEqual([]);
  });

  it("reads YTD totals for the selected year only", async () => {
    ytd.findMany.mockResolvedValue([
      { year: 2025, financialAccountId: "a1", source: "EMPLOYEE_PRETAX", amount: "18000" },
      { year: 2026, financialAccountId: "a1", source: "EMPLOYEE_PRETAX", amount: "9000" },
    ] as never);
    const data = await getRetirementPageData("u1", TODAY, 2025);
    expect(data.ytdContributions).toEqual([
      { financialAccountId: "a1", source: "EMPLOYEE_PRETAX", amount: 18_000 },
    ]);
    expect(data.people[0].limits.electiveDeferral.used).toBe(18_000);
  });

  it("offers every year with data, newest first, including the current one", async () => {
    contribution.findMany.mockResolvedValue([
      contributionRow("c1", "2024-06-01", "1000", null),
      contributionRow("c2", "2026-03-01", "1000", 2025),
    ] as never);
    const data = await getRetirementPageData("u1", TODAY);
    expect(data.availableTaxYears).toEqual([2026, 2025, 2024]);
  });

  it("ignores a future year and falls back to the current one", async () => {
    const data = await getRetirementPageData("u1", TODAY, 2030);
    expect(data.currentTaxYear).toBe(2026);
    expect(data.availableTaxYears).toEqual([2026]);
  });
});

describe("getRetirementPageData per person", () => {
  const JUNE = "2026-06-15";

  const personRow = (over: object) => ({
    id: "sam",
    name: "Sam",
    birthYear: 1990,
    salary: "100000",
    salaryGrowthRate: "0",
    hsaFamily: false,
    ...over,
  });
  const accountRow = (id: string, kind: string, personId: string | null, over: object = {}) => ({
    id,
    name: id,
    type: "RETIREMENT",
    currentBalance: "1000",
    color: "#000",
    archived: false,
    retirementSettings: { included: true, kind, personId },
    ...over,
  });
  const paidIn = (financialAccountId: string, amount: string, over: object = {}) => ({
    id: `${financialAccountId}-${amount}`,
    financialAccountId,
    date: new Date("2026-02-01T00:00:00.000Z"),
    amount,
    source: "EMPLOYEE_PRETAX",
    taxYear: null,
    note: null,
    financialAccount: { name: financialAccountId },
    ...over,
  });
  const monthlyRow = (financialAccountId: string, over: object = {}) => ({
    id: `s-${financialAccountId}`,
    financialAccountId,
    basis: "AMOUNT",
    amount: "500",
    percentOfSalary: null,
    source: "EMPLOYEE_PRETAX",
    frequency: "MONTHLY",
    interval: 1,
    startDate: new Date("2020-01-01T00:00:00.000Z"),
    endDate: null,
    dayOfMonth: 1,
    weekday: null,
    ...over,
  });
  const matchRow = (financialAccountId: string, upTo: number) => ({
    id: `m-${financialAccountId}`,
    financialAccountId,
    tiers: [{ matchPercent: 100, upToPercentOfSalary: upTo }],
    annualCap: null,
  });

  beforeEach(() => {
    plan.findUnique.mockResolvedValue({ ...planRow, annualSpending: "60000" } as never);
    person.findMany.mockResolvedValue([
      personRow({}),
      personRow({ id: "alex", name: "Alex", salary: "50000" }),
    ] as never);
    account.findMany.mockResolvedValue([
      accountRow("sam401k", "K401", "sam"),
      accountRow("alex401k", "K401", "alex"),
    ] as never);
  });

  it("converts an old plan first, except in demo mode", async () => {
    await getRetirementPageData("u1", JUNE);
    expect(ensurePeople).toHaveBeenCalledWith("u1", JUNE);
    vi.mocked(ensurePeople).mockClear();
    vi.stubEnv("DEMO_MODE", "true");
    await getRetirementPageData("u1", JUNE);
    vi.unstubAllEnvs();
    expect(ensurePeople).not.toHaveBeenCalled();
  });

  it("gives two people with different employers their own limit", async () => {
    contribution.findMany.mockResolvedValue([
      paidIn("sam401k", "20000"),
      paidIn("alex401k", "15000"),
    ] as never);
    const { people } = await getRetirementPageData("u1", JUNE);
    expect(people.map((p) => p.name)).toEqual(["Sam", "Alex"]);
    expect(people.map((p) => p.limits.electiveDeferral.limit)).toEqual([24_500, 24_500]);
    expect(people.map((p) => p.limits.electiveDeferral.remaining)).toEqual([4_500, 9_500]);
  });

  it("keeps one person's year-to-date totals away from the other's log", async () => {
    contribution.findMany.mockResolvedValue([
      paidIn("sam401k", "1000"),
      paidIn("alex401k", "15000"),
    ] as never);
    ytd.findMany.mockResolvedValue([
      { year: 2026, financialAccountId: "sam401k", source: "EMPLOYEE_PRETAX", amount: "18000" },
    ] as never);
    const [sam, alex] = (await getRetirementPageData("u1", JUNE)).people;
    expect(sam.limits.electiveDeferral.used).toBe(18_000);
    expect(sam.limits.usesYtdOverride).toBe(true);
    expect(alex.limits.electiveDeferral.used).toBe(15_000);
    expect(alex.limits.usesYtdOverride).toBe(false);
  });

  it("uses each person's own HSA coverage", async () => {
    person.findMany.mockResolvedValue([
      personRow({ hsaFamily: true }),
      personRow({ id: "alex", name: "Alex" }),
    ] as never);
    account.findMany.mockResolvedValue([
      accountRow("samHsa", "HSA", "sam"),
      accountRow("alexHsa", "HSA", "alex"),
    ] as never);
    const [sam, alex] = (await getRetirementPageData("u1", JUNE)).people;
    expect(sam.limits.hsa!.limit).toBe(8_750);
    expect(alex.limits.hsa!.limit).toBe(4_400);
  });

  it("goes by the saved kind, and counts an archived IRA's deposits but not its balance", async () => {
    account.findMany.mockResolvedValue([
      accountRow("Vanguard", "ROTH_IRA", "sam"),
      accountRow("Old account", "TRADITIONAL_IRA", "sam", { archived: true }),
    ] as never);
    contribution.findMany.mockResolvedValue([
      paidIn("Vanguard", "2000", { source: "EMPLOYEE_ROTH" }),
      paidIn("Old account", "1000"),
    ] as never);
    const data = await getRetirementPageData("u1", JUNE);
    expect(data.accounts.map((a) => [a.id, a.isIra])).toEqual([["Vanguard", true]]);
    expect(data.totalBalance).toBe(1_000);
    expect(data.people[0].limits.ira.used).toBe(3_000);
    expect(data.people[0].limits.electiveDeferral.used).toBe(0);
  });

  it("shows no bar for an archived account that took nothing that year", async () => {
    account.findMany.mockResolvedValue([
      accountRow("Old HSA", "HSA", "sam", { archived: true }),
    ] as never);
    contribution.findMany.mockResolvedValue([
      paidIn("Old HSA", "500", { date: new Date("2025-02-01T00:00:00.000Z") }),
    ] as never);
    const now = await getRetirementPageData("u1", JUNE);
    const before = await getRetirementPageData("u1", JUNE, 2025);
    expect(now.people[0].limits.hsa).toBeNull();
    expect(before.people[0].limits.hsa!.used).toBe(500);
  });

  it("reports every match on its own account's deferrals, and advises on the worst", async () => {
    account.findMany.mockResolvedValue([
      accountRow("jobA", "K401", "sam"),
      accountRow("jobB", "K403B", "sam"),
      accountRow("alex401k", "K401", "alex"),
    ] as never);
    schedule.findMany.mockResolvedValue([
      monthlyRow("jobA"),
      monthlyRow("jobB", { amount: "100" }),
      monthlyRow("alex401k", { basis: "PERCENT_OF_SALARY", amount: null, percentOfSalary: "6" }),
    ] as never);
    match.findMany.mockResolvedValue([
      matchRow("jobA", 7),
      matchRow("jobB", 4),
      matchRow("alex401k", 6),
    ] as never);
    const data = await getRetirementPageData("u1", JUNE);
    const [sam, alex] = data.people;
    // 6,000 of 7,000 earned at one job, 1,200 of 4,000 at the other.
    expect(sam.matches.map((m) => [m.accountName, m.result.forfeited])).toEqual([
      ["jobA", 1_000],
      ["jobB", 2_800],
    ]);
    expect(sam.advice.steps[0]).toMatchObject({ key: "match", amount: 2_800 });
    // 6% of Alex's own 50,000.
    expect(alex.schedules).toMatchObject([{ amount: 250, percentOfSalary: 6 }]);
    expect(alex.matches[0].result).toMatchObject({ projectedMatch: 3_000, forfeitureIsMaterial: false });
    expect(data.currentMonthlyEmployerMatch).toBe(850);
  });

  it("splits retirement spending by share of salary, or evenly without one", async () => {
    const ratesFor = async (sam: string, alex: string) => {
      person.findMany.mockResolvedValue([
        personRow({ salary: sam }),
        personRow({ id: "alex", name: "Alex", salary: alex }),
      ] as never);
      const { people } = await getRetirementPageData("u1", JUNE);
      return people.map((p) => p.advice.projectedRetirementRate);
    };
    // 45,000 and 15,000 of the 60,000, then 30,000 each.
    expect(await ratesFor("150000", "50000")).toEqual([12, 10]);
    expect(await ratesFor("0", "0")).toEqual([12, 12]);
  });

  const jointAdvice = async (salary: string, annualSpending: string, filingStatus = "MARRIED_JOINT") => {
    plan.findUnique.mockResolvedValue({ ...planRow, annualSpending, filingStatus } as never);
    person.findMany.mockResolvedValue([
      personRow({ salary }),
      personRow({ id: "alex", name: "Alex", salary }),
    ] as never);
    return (await getRetirementPageData("u1", JUNE)).people.map((p) => p.advice);
  };

  it("taxes joint filers on their combined pay and spending", async () => {
    for (const advice of await jointAdvice("100000", "80000")) {
      expect(advice).toMatchObject({
        currentMarginalRate: 22, projectedRetirementRate: 12, lean: "TRADITIONAL", rothIraPhasedOut: false,
      });
    }
    for (const advice of await jointAdvice("130000", "100000")) {
      expect(advice).toMatchObject({
        currentMarginalRate: 24, projectedRetirementRate: 12, rothIraPhasedOut: true,
      });
    }
  });

  it("taxes everyone else on their own pay and share of spending", async () => {
    // Combined, 260,000 would be past every single filer's Roth limit.
    for (const advice of await jointAdvice("130000", "100000", "SINGLE")) {
      expect(advice).toMatchObject({
        currentMarginalRate: 24, projectedRetirementRate: 12, rothIraPhasedOut: false,
      });
    }
  });

  it("measures a joint filer's match against their own salary", async () => {
    schedule.findMany.mockResolvedValue([monthlyRow("sam401k")] as never);
    match.findMany.mockResolvedValue([matchRow("sam401k", 6)] as never);
    plan.findUnique.mockResolvedValue({ ...planRow, filingStatus: "MARRIED_JOINT" } as never);
    const [sam] = (await getRetirementPageData("u1", JUNE)).people;
    expect(sam.matches[0].result).toMatchObject({ currentDeferralPercent: 6, forfeited: 0 });
  });

  it("leaves an archived account's schedule off the lists", async () => {
    account.findMany.mockResolvedValue([
      accountRow("sam401k", "K401", "sam"),
      accountRow("Old job", "K401", "sam", { archived: true }),
    ] as never);
    schedule.findMany.mockResolvedValue([monthlyRow("sam401k"), monthlyRow("Old job")] as never);
    const data = await getRetirementPageData("u1", JUNE);
    expect(data.contributionSchedules.map((s) => s.accountName)).toEqual(["sam401k"]);
    expect(data.people[0].schedules.map((s) => s.accountName)).toEqual(["sam401k"]);
  });

  it("skips and logs a match it can't read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    match.findMany.mockResolvedValue([{ ...matchRow("sam401k", 6), id: "bad-match", tiers: "100%" }] as never);
    const data = await getRetirementPageData("u1", JUNE);
    expect(data.employerMatches).toEqual([]);
    expect(warn.mock.calls.flat().join()).toContain("bad-match");
    warn.mockRestore();
  });

  it("only advises on a workplace plan someone can defer into", async () => {
    account.findMany.mockResolvedValue([
      accountRow("Taxable", "BROKERAGE", "sam"),
      accountRow("State", "K457B", "alex"),
    ] as never);
    schedule.findMany.mockResolvedValue([monthlyRow("State")] as never);
    const [sam, alex] = (await getRetirementPageData("u1", JUNE)).people;
    expect(sam.advice.steps.map((s) => s.key)).toEqual(["ira"]);
    expect(alex.advice.steps).toMatchObject([{ key: "401k-fill", amount: 18_500 }]);
  });

  it("leaves excluded accounts, their schedules and deposits out of household figures", async () => {
    account.findMany.mockResolvedValue([
      accountRow("in", "K401", "sam", { currentBalance: "10000" }),
      accountRow("out", "BROKERAGE", null, {
        type: "INVESTMENT",
        currentBalance: "5000",
        retirementSettings: { included: false, kind: "BROKERAGE", personId: null },
      }),
      accountRow("house fund", "CASH", null, { type: "SAVINGS", retirementSettings: null }),
    ] as never);
    schedule.findMany.mockResolvedValue([monthlyRow("in"), monthlyRow("out")] as never);
    contribution.findMany.mockResolvedValue([paidIn("in", "700"), paidIn("out", "900")] as never);
    snapshot.findMany.mockResolvedValue([{ accountId: "in", balance: "9000" }] as never);
    const data = await getRetirementPageData("u1", JUNE);
    expect(data.accounts.map((a) => a.id)).toEqual(["in"]);
    expect(data.totalBalance).toBe(10_000);
    expect(data.currentMonthlyContribution).toBe(500);
    expect(data.growth).toMatchObject({ contributed: 700, marketReturn: 300 });
  });

  it("still gives each person their details when the old plan has no birth year", async () => {
    plan.findUnique.mockResolvedValue({ ...planRow, birthYear: null, annualSpending: "60000" } as never);
    const data = await getRetirementPageData("u1", JUNE);
    expect(data.hasPlan).toBe(true);
    expect(data.projection).toBeNull();
    expect(data.people).toHaveLength(2);
  });

  it("counts the employer match when the old plan has no birth year", async () => {
    plan.findUnique.mockResolvedValue({ ...planRow, birthYear: null, annualSpending: "60000" } as never);
    account.findMany.mockResolvedValue([accountRow("work", "K401", "sam")] as never);
    schedule.findMany.mockResolvedValue([monthlyRow("work")] as never);
    match.findMany.mockResolvedValue([
      { id: "m1", financialAccountId: "work", tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }], annualCap: null },
    ] as never);
    // $500 a month is 6% of $100k, so the whole 3% is matched.
    expect((await getRetirementPageData("u1", JUNE)).currentMonthlyEmployerMatch).toBe(250);
  });
});
