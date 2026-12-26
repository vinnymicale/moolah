import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    retirementPlan: { findUnique: vi.fn(), count: vi.fn() },
    retirementPerson: { findMany: vi.fn() },
    retirementItem: { findMany: vi.fn() },
    retirementScenario: { findMany: vi.fn() },
    financialAccount: { findMany: vi.fn() },
    contributionSchedule: { findMany: vi.fn() },
    employerMatch: { findMany: vi.fn() },
    householdMember: { findMany: vi.fn() },
    transaction: { findMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/prisma";
import { earlyAccessGap } from "@/lib/retirement-plan/early-access";
import { simulateBands } from "@/lib/retirement-plan/simulate";
import { survivorCheck } from "@/lib/retirement-plan/survivor";
import { getRetirementPlanView } from "./retirement-plan";

const TODAY = "2026-10-15";
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const planRow = {
  householdId: "h1",
  birthYear: 1980,
  annualSpending: "40000",
  survivorSpendingPercent: "75",
  taxAllowancePercent: "10",
  healthcareGrowth: "1.5",
  ssCutPercent: "0",
  ssCutStartYear: 2033,
  expectedReturn: "7",
  inflationRate: "3",
  volatility: "12",
  planToAge: 95,
  partnerCoverage: true,
  filingStatus: "SINGLE",
  completedAt: day("2026-01-01"),
  convertedAt: day("2026-01-01"),
  reviewedAt: day("2026-01-02"),
  updatedAt: day("2026-01-02"),
  currentAnnualSalary: "50000",
  incomeReplacementRatio: "80",
};

const personRow = (over: object = {}) => ({
  id: "sam",
  name: "Sam",
  userId: "u1",
  birthYear: 1980,
  retireAge: 65,
  salary: "100000",
  salaryGrowthRate: "0",
  ssMonthlyAtFra: "2500",
  ssStopWorkAge: null,
  ssStopWorkMonthly: null,
  claimAge: 67,
  healthcarePre65: "18000",
  healthcareFrom65: "7500",
  hsaFamily: false,
  ...over,
});

const accountRow = (id: string, type: string, currentBalance: string, over: object = {}) => ({
  id,
  name: id,
  type,
  isAsset: type !== "LOAN",
  currentBalance,
  color: "#000",
  minimumPayment: null,
  termMonths: null,
  originationDate: null,
  retirementSettings: null,
  ...over,
});

const settings = (over: object = {}) => ({
  included: true,
  kind: "K401",
  personId: "sam",
  isRoth: false,
  governmental: true,
  rothContributions: "0",
  ...over,
});

const scheduleRow = (financialAccountId: string, over: object = {}) => ({
  id: `s-${financialAccountId}`,
  financialAccountId,
  basis: "AMOUNT",
  amount: "1000",
  percentOfSalary: null,
  source: "EMPLOYEE_PRETAX",
  frequency: "MONTHLY",
  interval: 1,
  startDate: day("2020-01-01"),
  endDate: null,
  dayOfMonth: 1,
  weekday: null,
  ...over,
});

const mortgage = (over: object = {}) =>
  accountRow("Mortgage", "LOAN", "200000", {
    minimumPayment: "2000",
    termMonths: 360,
    originationDate: day("2011-06-01"),
    ...over,
  });

const itemRow = (over: object = {}) => ({
  id: "i1",
  name: "Pension",
  kind: "income",
  annualAmount: "6000",
  personId: "sam",
  start: { type: "age", age: 65 },
  end: { type: "never" },
  inflationLinked: false,
  affectsSavings: false,
  ...over,
});

const rows = (query: unknown, value: unknown[]) =>
  vi.mocked(query as () => Promise<unknown>).mockResolvedValue(value);

const savedPlan = (over: object) =>
  vi.mocked(prisma.retirementPlan.findUnique).mockResolvedValue({ ...planRow, ...over } as never);

const only401k = (balance: string) =>
  rows(prisma.financialAccount.findMany, [
    accountRow("401k", "RETIREMENT", balance, { retirementSettings: settings() }),
  ]);

const load = (over: Partial<Parameters<typeof getRetirementPlanView>[0]> = {}) =>
  getRetirementPlanView({
    householdId: "h1",
    todayISO: TODAY,
    viewerId: "u1",
    canViewTransactions: false,
    canManage: true,
    canViewAccounts: true,
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.retirementPlan.count).mockResolvedValue(0);
  savedPlan({});
  rows(prisma.retirementPerson.findMany, [personRow()]);
  rows(prisma.retirementItem.findMany, []);
  rows(prisma.retirementScenario.findMany, []);
  only401k("300000");
  rows(prisma.contributionSchedule.findMany, []);
  rows(prisma.employerMatch.findMany, []);
  rows(prisma.householdMember.findMany, [{ userId: "u1", user: { name: "Sam" } }]);
  rows(prisma.transaction.findMany, []);
});

describe("status", () => {
  it("is no-accounts with nothing that could fund retirement", async () => {
    rows(prisma.financialAccount.findMany, [accountRow("Savings", "SAVINGS", "100"), mortgage()]);
    expect((await load()).status).toBe("no-accounts");
  });

  it("is setup until a plan is saved, with no input or answer", async () => {
    vi.mocked(prisma.retirementPlan.findUnique).mockResolvedValue(null);
    const view = await load();
    expect(view).toMatchObject({ status: "setup", input: null, answer: null, bands: [], settings: null });
    expect(view.accounts).toHaveLength(1);
  });

  it("is setup for a complete plan with no birth year, which is never converted", async () => {
    savedPlan({ birthYear: null, convertedAt: null, reviewedAt: null });
    rows(prisma.retirementPerson.findMany, []);
    expect(await load()).toMatchObject({ status: "setup", input: null, answer: null, needsReview: false });
  });

  it("reports missing spending when conversion couldn't find any", async () => {
    savedPlan({ annualSpending: null, reviewedAt: null });
    const view = await load();
    expect(view).toMatchObject({ status: "ready", needsReview: true, bands: [], earlyAccess: null });
    expect(view.answer!.state).toEqual({ kind: "missing", field: "spending" });
    expect(view.settings!.annualSpending).toBeNull();
  });

  it("needs review once converted, until someone confirms", async () => {
    expect((await load()).needsReview).toBe(false);
    savedPlan({ reviewedAt: null });
    expect((await load()).needsReview).toBe(true);
  });

  it("says where converted spending came from, until someone saves the settings", async () => {
    const converted = { reviewedAt: null, updatedAt: day("2026-01-01") };
    savedPlan(converted);
    expect((await load()).spendingSource).toBe("salary");
    // Half a cent, which the database and the browser round differently.
    savedPlan({
      ...converted,
      annualSpending: "34002.47",
      currentAnnualSalary: "40002.90",
      incomeReplacementRatio: "85",
    });
    expect((await load()).spendingSource).toBe("salary");
    savedPlan({ ...converted, annualSpending: "41500" });
    expect((await load()).spendingSource).toBe("transactions");
    savedPlan({ ...converted, updatedAt: day("2026-01-02") });
    expect((await load()).spendingSource).toBeNull();
    savedPlan({ ...converted, annualSpending: null });
    expect((await load()).spendingSource).toBeNull();
  });
});

describe("conversion and transactions", () => {
  it("checks for an old plan first, except in demo mode", async () => {
    await load();
    expect(prisma.retirementPlan.count).toHaveBeenCalledTimes(1);
    vi.stubEnv("DEMO_MODE", "true");
    await load();
    vi.unstubAllEnvs();
    expect(prisma.retirementPlan.count).toHaveBeenCalledTimes(1);
  });

  it("reads no transactions for someone who can't view them", async () => {
    expect((await load()).spendingSuggestion).toBeNull();
    expect(prisma.transaction.findMany).not.toHaveBeenCalled();
  });

  it("suggests spending for someone who can", async () => {
    rows(
      prisma.transaction.findMany,
      Array.from({ length: 9 }, (_, month) => ({
        id: `t${month}`,
        type: "EXPENSE",
        accountId: "checking",
        isTransfer: false,
        transferPeerId: null,
        editedFields: [],
        date: new Date(Date.UTC(2026, month, 10)),
        amount: "3000",
        description: "Shop",
        categoryId: "c1",
        category: { name: "Groceries" },
        recurringRuleId: null,
        splits: [],
        account: { type: "CHECKING", retirementSettings: null },
      })),
    );
    expect((await load({ canViewTransactions: true })).spendingSuggestion).toMatchObject({
      months: 9,
      amount: 36_000,
    });
  });
});

describe("accounts", () => {
  it("asks who owns an IRA but still counts it", async () => {
    rows(prisma.financialAccount.findMany, [accountRow("Roth IRA", "RETIREMENT", "40000")]);
    const view = await load();
    expect(view.accounts[0]).toMatchObject({
      kind: "ROTH_IRA", included: true, ownerId: null, needsOwner: true, governmental: true, rothContributions: 0,
    });
    expect(view.input!.startingBalance).toBe(40_000);
  });

  it("asks for an owner when a percent-of-salary contribution has no salary to go by", async () => {
    const brokerage = (personId: string | null) =>
      rows(prisma.financialAccount.findMany, [
        accountRow("Brokerage", "INVESTMENT", "1", { retirementSettings: settings({ kind: "BROKERAGE", personId }) }),
      ]);
    const percent = { basis: "PERCENT_OF_SALARY", amount: null, percentOfSalary: "5" };
    const asks = async () => (await load()).accounts[0].needsOwner;

    brokerage(null);
    rows(prisma.contributionSchedule.findMany, [scheduleRow("Brokerage")]);
    expect(await asks()).toBe(false);
    rows(prisma.contributionSchedule.findMany, [scheduleRow("Brokerage", percent)]);
    expect(await asks()).toBe(true);
    rows(prisma.contributionSchedule.findMany, [scheduleRow("Brokerage", { ...percent, endDate: day("2024-01-01") })]);
    expect(await asks()).toBe(false);
    brokerage("sam");
    rows(prisma.contributionSchedule.findMany, [scheduleRow("Brokerage", percent)]);
    expect(await asks()).toBe(false);
  });

  it("reads a workplace plan's Roth flag from its name until someone saves one", async () => {
    rows(prisma.financialAccount.findMany, [
      accountRow("Roth 401(k)", "RETIREMENT", "1"),
      accountRow("Roth IRA", "RETIREMENT", "1"),
      accountRow("Roth 403(b)", "RETIREMENT", "1", { retirementSettings: settings({ kind: "K403B" }) }),
    ]);
    expect((await load()).accounts.map((a) => a.isRoth)).toEqual([true, false, false]);
  });

  it("never loads archived accounts, which can have settings rows too", async () => {
    await load();
    expect(vi.mocked(prisma.financialAccount.findMany).mock.calls[0][0]!.where).toEqual({
      householdId: "h1",
      archived: false,
    });
  });

  it("counts savings only when included, and never an excluded investment or its schedules", async () => {
    const withSavings = (retirementSettings: object | null) =>
      rows(prisma.financialAccount.findMany, [
        accountRow("Brokerage", "INVESTMENT", "50000", {
          retirementSettings: settings({ included: false, kind: "BROKERAGE", personId: null }),
        }),
        accountRow("IRA", "RETIREMENT", "10000", { retirementSettings: settings({ kind: "TRADITIONAL_IRA" }) }),
        accountRow("Savings", "SAVINGS", "7000", { retirementSettings }),
      ]);
    rows(prisma.contributionSchedule.findMany, [scheduleRow("Brokerage")]);

    withSavings(null);
    const without = await load();
    expect(without.input!.startingBalance).toBe(10_000);
    expect(without.input!.jointContributions.every((c) => c === 0)).toBe(true);
    expect(without.input!.people[0].ownContributions.every((c) => c === 0)).toBe(true);
    expect(without.accounts.map((a) => [a.id, a.included])).toEqual([
      ["IRA", true], ["Brokerage", false], ["Savings", false],
    ]);

    withSavings(settings({ kind: "CASH", personId: null }));
    const counted = await load();
    expect(counted.input!.startingBalance).toBe(17_000);
    expect(counted.accounts.find((a) => a.id === "Savings")!.needsOwner).toBe(false);
  });

  it("describes included accounts for the early-access check", async () => {
    rows(prisma.financialAccount.findMany, [
      accountRow("401k", "RETIREMENT", "1000", { retirementSettings: settings() }),
      accountRow("Old 401k", "RETIREMENT", "2000", { retirementSettings: settings() }),
      accountRow("House", "PROPERTY", "9000"),
    ]);
    rows(prisma.contributionSchedule.findMany, [
      scheduleRow("401k"),
      scheduleRow("Old 401k", { endDate: day("2024-01-01") }),
    ]);
    const k401 = { ownerId: "sam", kind: "K401", governmental: true, rothContributions: 0 };
    expect((await load()).accessAccounts).toEqual([
      { ...k401, balance: 1_000, currentEmployer: true },
      { ...k401, balance: 2_000, currentEmployer: false },
    ]);
  });
});

describe("the simulation's input", () => {
  it("carries the settings, the part year and each owner's capped contributions", async () => {
    rows(prisma.contributionSchedule.findMany, [
      scheduleRow("401k", { basis: "PERCENT_OF_SALARY", amount: null, percentOfSalary: "30" }),
    ]);
    rows(prisma.employerMatch.findMany, [
      { financialAccountId: "401k", tiers: [{ matchPercent: 50, upToPercentOfSalary: 6 }], annualCap: null },
    ]);
    const { input, capped } = await load();
    expect(input).toMatchObject({
      startYear: 2026,
      firstYearFraction: 0.25,
      annualSpending: 40_000,
      survivorSpendingPercent: 75,
      taxAllowancePercent: 10,
      volatility: 12,
      extraMonthlySavings: 0,
      stopContributing: false,
    });
    const [sam] = input!.people;
    // 30% of 100,000 is over the 24,500 limit, and Sam isn't 50 until 2030.
    expect(sam.ownContributions[1]).toBeCloseTo(24_500);
    expect(sam.pretaxContributions[1]).toBeCloseTo(24_500);
    expect(sam.employerContributions[1]).toBeCloseTo(3_000);
    // Through 2074, the year Sam is 94.
    expect(sam.ownContributions).toHaveLength(49);
    expect(capped).toEqual([{ personId: "sam", group: "deferral" }]);
  });

  it("draws the headline year, or the best year when none is safe", async () => {
    only401k("900000");
    const safe = await load();
    const { state } = safe.answer!;
    if (state.kind !== "safe") throw new Error(`expected a safe year, got ${state.kind}`);
    expect(state.shift).not.toBe(0);
    expect(safe.bands).toEqual(simulateBands(safe.input!, state.shift));
    expect(safe.survivor).toEqual(survivorCheck(safe.input!, state.shift));

    only401k("1000");
    // Young enough that retiring as planned would lock the money away.
    rows(prisma.retirementPerson.findMany, [personRow({ retireAge: 50 })]);
    const none = await load();
    const best = none.answer!.state;
    if (best.kind !== "none") throw new Error(`expected no safe year, got ${best.kind}`);
    expect(best.shift).not.toBe(0);
    expect(none.bands).toEqual(simulateBands(none.input!, best.shift));
    const accessAt = (shift: number) => earlyAccessGap(none.input!, none.accessAccounts, shift);
    expect(none.earlyAccess).toEqual(accessAt(best.shift));
    expect(none.earlyAccess).not.toEqual(accessAt(0));
    rows(prisma.retirementPerson.findMany, [personRow()]);

    only401k("50000000");
    const now = await load();
    expect(now.answer!.state.kind).toBe("now");
    expect(now.bands).toEqual(simulateBands(now.input!, 2026 - 2045));
  });
});

it("marks only the viewer's linked person", async () => {
  rows(prisma.retirementPerson.findMany, [
    personRow(),
    personRow({ id: "alex", name: "Alex", userId: "u2" }),
    personRow({ id: "kim", name: "Kim", userId: null }),
  ]);
  expect((await load()).people.map((p) => p.isViewer)).toEqual([true, false, false]);
  expect((await load({ viewerId: null })).people.some((p) => p.isViewer)).toBe(false);
});

it("skips and logs unreadable items and scenarios, and keeps the rest", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  rows(prisma.retirementItem.findMany, [
    itemRow(),
    itemRow({ id: "bad-start", start: { type: "someday" } }),
    itemRow({ id: "bad-end", end: null }),
    itemRow({ id: "nobody's-age", personId: null }),
    itemRow({ id: "nobody's-retirement", personId: null, start: { type: "retirement" } }),
  ]);
  rows(prisma.retirementScenario.findMany, [
    { id: "good", name: "Spend less", overrides: { annualSpending: 35000 }, createdBy: { name: "Sam" }, updatedAt: new Date("2026-12-20T10:00:00Z") },
    { id: "bad", name: "Old", overrides: { annualSpending: "lots" }, createdBy: null },
  ]);
  rows(prisma.employerMatch.findMany, [{ id: "bad-match", financialAccountId: "401k", tiers: null, annualCap: null }]);
  const view = await load();
  expect(view.items).toMatchObject([{ id: "i1", annualAmount: 6_000, enabled: true }]);
  expect(view.input!.items).toEqual(view.items);
  expect(view.scenarios).toEqual([
    { id: "good", name: "Spend less", overrides: { annualSpending: 35_000 }, createdByName: "Sam", updatedAt: "2026-12-20T10:00:00.000Z" },
  ]);
  const logged = warn.mock.calls.flat().join("\n");
  const skipped = ["bad-start", "bad-end", "nobody's-age", "nobody's-retirement", "scenario bad", "bad-match"];
  for (const id of skipped) expect(logged).toContain(id);
  expect(warn).toHaveBeenCalledTimes(skipped.length);
  warn.mockRestore();
});

describe("what each viewer is sent", () => {
  const viewer = { canManage: false, canViewAccounts: false };

  beforeEach(() => {
    rows(prisma.financialAccount.findMany, [
      accountRow("401k", "RETIREMENT", "300000", { retirementSettings: settings() }),
      accountRow("Secret savings", "SAVINGS", "7654"),
      mortgage(),
    ]);
  });

  it.each([
    ["someone who can only view the page", viewer, ["401k"], 0],
    ["someone who can view accounts", { ...viewer, canViewAccounts: true }, ["401k", "Secret savings"], 0],
    ["someone who can edit the plan", { ...viewer, canManage: true }, ["401k", "Secret savings"], 1],
  ])("picks accounts and loans for %s", async (_, access, accounts, loans) => {
    const view = await load(access);
    expect(view.accounts.map((a) => a.id)).toEqual(accounts);
    expect(view.loanSuggestions).toHaveLength(loans);
  });

  it("changes nothing else, and leaves no trace of what was held back", async () => {
    const full = await load();
    const limited = await load(viewer);
    expect(limited).toEqual({ ...full, accounts: [full.accounts[0]], loanSuggestions: [] });
    expect(JSON.stringify(limited)).not.toMatch(/Secret savings|7654|Mortgage/);
  });

  it("still says a plan needs setting up when every account is left out", async () => {
    rows(prisma.financialAccount.findMany, [
      accountRow("401k", "RETIREMENT", "1000", { retirementSettings: settings({ included: false }) }),
    ]);
    savedPlan({ completedAt: null });
    expect(await load(viewer)).toMatchObject({ status: "setup", accounts: [] });
  });
});

describe("loanSuggestions", () => {
  const suggest = async (...loans: object[]) => {
    rows(prisma.financialAccount.findMany, [accountRow("401k", "RETIREMENT", "1000"), ...loans]);
    return (await load()).loanSuggestions;
  };

  it("turns a loan's payment and term into a yearly cost with an end", async () => {
    expect(await suggest(mortgage())).toEqual([
      { accountId: "Mortgage", name: "Mortgage", annualAmount: 24_000, endYear: 2041 },
    ]);
  });

  it("leaves out loans ending this year, missing terms, paid off, or already listed", async () => {
    expect(await suggest(mortgage({ termMonths: 180 }))).toEqual([]); // June 2026
    expect(await suggest(mortgage({ minimumPayment: null }))).toEqual([]);
    expect(await suggest(mortgage({ originationDate: null }))).toEqual([]);
    expect(await suggest(mortgage({ currentBalance: "0" }))).toEqual([]);
    rows(prisma.retirementItem.findMany, [itemRow({ name: " mortgage ", kind: "cost" })]);
    expect(await suggest(mortgage())).toEqual([]);
  });
});
