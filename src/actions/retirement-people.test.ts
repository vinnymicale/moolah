// Saving the household's shared retirement plan: permissions, household
// isolation, validation and audit trail, with the database stubbed.

import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/household", () => ({ requireCapability: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));
const today = { value: "2026-12-21" };
vi.mock("@/lib/user-tz", () => ({ userTodayISO: async () => today.value }));

const demoMode = { value: false };
vi.mock("@/lib/demo-guard", () => ({ isDemoMode: () => demoMode.value }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(),
    retirementPerson: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    retirementAccountSettings: { findFirst: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    retirementItem: { findFirst: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    retirementPlan: { findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    financialAccount: { findFirst: vi.fn(), findMany: vi.fn() },
    householdMember: { findFirst: vi.fn() },
    contributionSchedule: { count: vi.fn(), findMany: vi.fn(), createMany: vi.fn() },
    employerMatch: { upsert: vi.fn() },
  },
}));

import {
  confirmReviewAction,
  deleteItemAction,
  deletePersonAction,
  finishSetupAction,
  saveAccountSettingsAction,
  saveItemAction,
  savePersonAction,
  savePlanSettingsAction,
} from "./retirement-people";
import { recordAudit } from "@/lib/audit";
import { requireCapability } from "@/lib/household";
import { prisma } from "@/lib/prisma";

const householdMock = vi.mocked(requireCapability);
const audit = vi.mocked(recordAudit);
const people = vi.mocked(prisma.retirementPerson);
const settings = vi.mocked(prisma.retirementAccountSettings);
const items = vi.mocked(prisma.retirementItem);
const plan = vi.mocked(prisma.retirementPlan);
const account = vi.mocked(prisma.financialAccount);
const member = vi.mocked(prisma.householdMember);
const schedules = vi.mocked(prisma.contributionSchedule);

const person = {
  name: "Sam",
  userId: null,
  birthYear: 1990,
  retireAge: 65,
  salary: 123_456,
  salaryGrowthRate: 1,
  ssMonthlyAtFra: 2_000,
  ssStopWorkAge: null,
  ssStopWorkMonthly: null,
  claimAge: 67,
  healthcarePre65: 18_000,
  healthcareFrom65: 7_500,
  hsaFamily: false,
};
const accountSettings = {
  personId: "p1",
  included: true,
  kind: "K401" as const,
  isRoth: false,
  governmental: true,
  rothContributions: 0,
};
const item = {
  name: "Pension",
  personId: "p1",
  kind: "income" as const,
  annualAmount: 987_654,
  start: { type: "age" as const, age: 65 },
  end: { type: "never" as const },
  inflationLinked: true,
  affectsSavings: false,
};
const planSettings = {
  annualSpending: 60_000,
  survivorSpendingPercent: 75,
  taxAllowancePercent: 10,
  healthcareGrowth: 1.5,
  ssCutPercent: 22,
  ssCutStartYear: 2033,
  volatility: 12,
  planToAge: 95,
  expectedReturn: 7,
  inflationRate: 3,
  filingStatus: "SINGLE" as const,
  partnerCoverage: true,
};
const setup = {
  people: [person, { ...person, name: "Alex" }],
  accounts: [{ ...accountSettings, financialAccountId: "a1", owner: 0 }],
  schedules: [
    {
      financialAccountId: "a1",
      basis: "AMOUNT" as const,
      amount: 500,
      source: "EMPLOYEE_PRETAX" as const,
      frequency: "MONTHLY" as const,
      interval: 1,
      startDate: "2026-12-21",
    },
  ],
  matches: [{ financialAccountId: "a1", tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }] }],
  settings: planSettings,
};

const everyAction = [
  ["savePerson", () => savePersonAction(null, person)],
  ["deletePerson", () => deletePersonAction("p1")],
  ["saveAccountSettings", () => saveAccountSettingsAction("a1", accountSettings)],
  ["saveItem", () => saveItemAction(null, item)],
  ["deleteItem", () => deleteItemAction("i1")],
  ["savePlanSettings", () => savePlanSettingsAction(planSettings)],
  ["confirmReview", () => confirmReviewAction()],
  ["finishSetup", () => finishSetupAction(setup)],
] as const;

const writes = () =>
  ([
    people.create,
    people.update,
    people.delete,
    settings.upsert,
    settings.deleteMany,
    settings.createMany,
    schedules.createMany,
    vi.mocked(prisma.employerMatch).upsert,
    items.create,
    items.update,
    items.delete,
    plan.upsert,
    plan.updateMany,
  ] as unknown as Mock[]).flatMap((m) => m.mock.calls);

beforeEach(() => {
  vi.clearAllMocks();
  demoMode.value = false;
  today.value = "2026-12-21";
  householdMock.mockResolvedValue({ userId: "u1", householdId: "h1" } as Awaited<ReturnType<typeof requireCapability>>);
  people.findFirst.mockResolvedValue({ id: "p1", householdId: "h1", name: "Sam", birthYear: 1990 } as never);
  people.findMany.mockResolvedValue([
    { id: "p1", birthYear: 1980, sortOrder: 0 },
    { id: "p2", birthYear: 1985, sortOrder: 4 },
  ] as never);
  people.create.mockResolvedValue({ id: "p3", name: "Sam" } as never);
  people.update.mockResolvedValue({ id: "p1", name: "Sam" } as never);
  account.findFirst.mockResolvedValue({ id: "a1", name: "Work plan", type: "RETIREMENT" } as never);
  member.findFirst.mockResolvedValue({ id: "m1" } as never);
  schedules.count.mockResolvedValue(0);
  items.findFirst.mockResolvedValue({ id: "i1", kind: "income", person: { name: "Sam" } } as never);
  items.count.mockResolvedValue(0);
  items.create.mockResolvedValue({ id: "i2" } as never);
  items.update.mockResolvedValue({ id: "i1" } as never);
  plan.findUnique.mockResolvedValue({ planToAge: 95 } as never);
  plan.updateMany.mockResolvedValue({ count: 1 });
  vi.mocked(prisma.$transaction as unknown as (work: (tx: unknown) => unknown) => unknown).mockImplementation((work) =>
    work(prisma),
  );
  people.count.mockResolvedValue(0);
  account.findMany.mockResolvedValue([{ id: "a1", name: "Work plan", type: "RETIREMENT" }] as never);
  schedules.findMany.mockResolvedValue([]);
});

describe.each(everyAction)("%s", (_, act) => {
  it("does nothing in demo mode", async () => {
    demoMode.value = true;
    expect(await act()).toMatchObject({ ok: true });
    expect(writes()).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("needs permission to manage retirement, and leaves an audit entry", async () => {
    expect(await act()).toMatchObject({ ok: true });
    expect(householdMock).toHaveBeenCalledWith("MANAGE_RETIREMENT");
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ householdId: "h1", actorId: "u1" }));
  });
});

describe("another household's ids", () => {
  it.each([
    ["person to update", () => savePersonAction("x", person), () => people.findFirst, "Person not found"],
    ["person to delete", () => deletePersonAction("x"), () => people.findFirst, "Person not found"],
    ["account", () => saveAccountSettingsAction("x", accountSettings), () => account.findFirst, "Account not found"],
    ["account owner", () => saveAccountSettingsAction("a1", accountSettings), () => people.findFirst, "Person not found"],
    ["item to update", () => saveItemAction("x", item), () => items.findFirst, "Item not found"],
    ["item to delete", () => deleteItemAction("x"), () => items.findFirst, "Item not found"],
    ["item's person", () => saveItemAction(null, item), () => people.findFirst, "Person not found"],
    ["linked login", () => savePersonAction(null, { ...person, userId: "x" }), () => member.findFirst, "Login not found"],
  ])("rejects the %s", async (_, act, lookup, error) => {
    lookup().mockResolvedValue(null);
    expect(await act()).toEqual({ ok: false, error });
    expect(lookup()).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ householdId: "h1" }) }),
    );
    expect(writes()).toEqual([]);
  });
});

describe("people", () => {
  it("creates in the caller's household, after the existing people", async () => {
    expect(await savePersonAction(null, person)).toEqual({ ok: true, data: { id: "p3" } });
    expect(people.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ householdId: "h1", name: "Sam", sortOrder: 5 }),
      select: { id: true },
    });
  });

  describe("filing status", () => {
    const switched = {
      where: { householdId: "h1", filingStatus: "SINGLE" },
      data: { filingStatus: "MARRIED_JOINT" },
    };

    it("goes from single to joint when a second person joins", async () => {
      people.findMany.mockResolvedValue([{ id: "p1", birthYear: 1980, sortOrder: 0 }] as never);
      expect((await savePersonAction(null, person)).ok).toBe(true);
      expect(plan.updateMany).toHaveBeenCalledWith(switched);
    });

    it("stays as chosen when a third person joins or someone is edited", async () => {
      await savePersonAction(null, person);
      people.findMany.mockResolvedValue([{ id: "p1", birthYear: 1980, sortOrder: 0 }] as never);
      await savePersonAction("p1", person);
      expect(plan.updateMany).not.toHaveBeenCalled();
    });
  });

  it("rejects a login already linked to someone else", async () => {
    people.findFirst.mockResolvedValue({ id: "p2" } as never);
    expect(await savePersonAction(null, { ...person, userId: "u2" })).toEqual({
      ok: false,
      error: "That login is already linked to another person.",
    });
    expect(writes()).toEqual([]);
  });

  it("lets someone keep the login they already have", async () => {
    people.findFirst.mockResolvedValueOnce({ id: "p1" } as never).mockResolvedValueOnce(null);
    expect((await savePersonAction("p1", { ...person, userId: "u2" })).ok).toBe(true);
    expect(people.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { userId: "u2", id: { not: "p1" } } }),
    );
  });

  it("only updates and deletes within the household", async () => {
    await savePersonAction("p1", person);
    await deletePersonAction("p1");
    const where = { id: "p1", householdId: "h1" };
    expect(people.update).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(people.delete).toHaveBeenCalledWith({ where });
  });

  it("won't leave a plan that has already ended when the youngest is removed", async () => {
    plan.findUnique.mockResolvedValue({ planToAge: 70 } as never);
    people.findMany.mockResolvedValue([
      { id: "p1", birthYear: 1990 },
      { id: "p2", birthYear: 1950 },
    ] as never);
    expect((await deletePersonAction("p1")).ok).toBe(false);
    expect((await deletePersonAction("p2")).ok).toBe(true);
  });

  it("won't leave a plan that has already ended when the youngest gets older", async () => {
    plan.findUnique.mockResolvedValue({ planToAge: 70 } as never);
    people.findMany.mockResolvedValue([
      { id: "p1", birthYear: 1990 },
      { id: "p2", birthYear: 1950 },
    ] as never);
    expect((await savePersonAction("p1", { ...person, birthYear: 1940 })).ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("keeps the last person", async () => {
    people.findMany.mockResolvedValue([{ id: "p1", birthYear: 1980 }] as never);
    expect(await deletePersonAction("p1")).toEqual({ ok: false, error: "A plan needs at least one person." });
    expect(people.delete).not.toHaveBeenCalled();
  });

  it.each([
    ["a blank name", { name: "  " }],
    ["a long name", { name: "x".repeat(61) }],
    ["a birth year before 1900", { birthYear: 1899 }],
    ["a birth year in the future", { birthYear: 3000 }],
    ["retiring before 30", { retireAge: 29 }],
    ["retiring after 100", { retireAge: 101 }],
    ["claiming before 62", { claimAge: 61 }],
    ["claiming after 70", { claimAge: 71 }],
    ["a negative salary", { salary: -1 }],
    ["a stop-work age with no amount", { ssStopWorkAge: 50 }],
    ["a stop-work amount with no age", { ssStopWorkMonthly: 900 }],
    ["a stop-work age before 30", { ssStopWorkAge: 29, ssStopWorkMonthly: 900 }],
    ["a stop-work age after 70", { ssStopWorkAge: 71, ssStopWorkMonthly: 900 }],
    ["a stop-work amount above the full one", { ssStopWorkAge: 50, ssStopWorkMonthly: 2_001 }],
  ])("rejects %s", async (_, change) => {
    expect((await savePersonAction(null, { ...person, ...change })).ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("takes this year from the user's own date", async () => {
    today.value = "2024-12-31";
    expect((await savePersonAction(null, { ...person, birthYear: 2025 })).ok).toBe(false);
    today.value = "2025-01-01";
    expect((await savePersonAction(null, { ...person, birthYear: 2025 })).ok).toBe(true);
  });

  it("rejects a youngest person already at the plan-to age", async () => {
    plan.findUnique.mockResolvedValue({ planToAge: 70 } as never);
    // Born 1956: 70 in 2026, so nothing is left to plan if they are the youngest.
    people.findMany.mockResolvedValue([{ id: "p1", birthYear: 1950 }] as never);
    expect((await savePersonAction(null, { ...person, birthYear: 1956 })).ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("allows an older person while someone younger is below the plan-to age", async () => {
    plan.findUnique.mockResolvedValue({ planToAge: 70 } as never);
    expect((await savePersonAction(null, { ...person, birthYear: 1950 })).ok).toBe(true);
  });
});

describe("account settings", () => {
  it("saves one row per account", async () => {
    await saveAccountSettingsAction("a1", accountSettings);
    expect(settings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { financialAccountId: "a1" },
        create: expect.objectContaining({ householdId: "h1", financialAccountId: "a1", personId: "p1" }),
      }),
    );
  });

  it("won't make a kind that needs an owner joint", async () => {
    expect(await saveAccountSettingsAction("a1", { ...accountSettings, personId: null })).toEqual({
      ok: false,
      error: "This kind of account belongs to one person.",
    });
    expect(writes()).toEqual([]);
  });

  it("won't make an account with a percent-of-salary schedule joint", async () => {
    schedules.count.mockResolvedValue(1);
    const result = await saveAccountSettingsAction("a1", { ...accountSettings, personId: null, kind: "BROKERAGE" });
    expect(result.ok).toBe(false);
    expect(schedules.count).toHaveBeenCalledWith({
      where: { householdId: "h1", financialAccountId: "a1", basis: "PERCENT_OF_SALARY", archived: false },
    });
    expect(writes()).toEqual([]);
  });

  it("needs an owner only while the account is included", async () => {
    schedules.count.mockResolvedValue(1);
    const leftOut = { ...accountSettings, personId: null, included: false };
    expect(await saveAccountSettingsAction("a1", leftOut)).toMatchObject({ ok: true });
    expect(await saveAccountSettingsAction("a1", { ...leftOut, included: true })).toEqual({
      ok: false,
      error: "This kind of account belongs to one person.",
    });
    expect(settings.upsert).toHaveBeenCalledTimes(1);
  });

  it("lets a brokerage account be joint", async () => {
    const result = await saveAccountSettingsAction("a1", { ...accountSettings, personId: null, kind: "BROKERAGE" });
    expect(result.ok).toBe(true);
  });

  it("drops details that don't apply to the kind", async () => {
    await saveAccountSettingsAction("a1", {
      ...accountSettings,
      kind: "HSA",
      isRoth: true,
      governmental: false,
      rothContributions: 5_000,
    });
    expect(settings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ isRoth: false, governmental: true, rothContributions: 0 }),
      }),
    );
  });

  it("rejects a liability account", async () => {
    account.findFirst.mockResolvedValue({ id: "a1", name: "Visa", type: "CREDIT_CARD" } as never);
    expect((await saveAccountSettingsAction("a1", accountSettings)).ok).toBe(false);
    expect(writes()).toEqual([]);
  });
});

describe("items", () => {
  it.each([
    ["starting at an age", { type: "age" as const, age: 60 }],
    ["starting at retirement", { type: "retirement" as const }],
  ])("needs a person when %s", async (_, start) => {
    expect((await saveItemAction(null, { ...item, personId: null, start })).ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("can belong to the household when it starts in a year", async () => {
    const result = await saveItemAction(null, { ...item, personId: null, start: { type: "year", year: 2030 } });
    expect(result).toEqual({ ok: true, data: { id: "i2" } });
  });

  it("can't end before it starts", async () => {
    const start = { type: "year" as const, year: 2030 };
    expect((await saveItemAction(null, { ...item, start, end: { type: "year", year: 2029 } })).ok).toBe(false);
    expect((await saveItemAction(null, { ...item, start, end: { type: "year", year: 2030 } })).ok).toBe(true);
  });

  it("can't end before the person reaches the start age", async () => {
    // Born 1990, so 65 in 2055.
    expect((await saveItemAction(null, { ...item, end: { type: "year", year: 2054 } })).ok).toBe(false);
    expect(writes()).toEqual([]);
    expect((await saveItemAction(null, { ...item, end: { type: "year", year: 2055 } })).ok).toBe(true);
  });

  it("can end any year when it starts at retirement, which moves", async () => {
    const start = { type: "retirement" as const };
    expect((await saveItemAction(null, { ...item, start, end: { type: "year", year: 2030 } })).ok).toBe(true);
  });

  it("needs a name and an amount above 0", async () => {
    expect((await saveItemAction(null, { ...item, name: "" })).ok).toBe(false);
    expect((await saveItemAction(null, { ...item, annualAmount: 0 })).ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("stops a household at 30, but still lets them be edited", async () => {
    items.count.mockResolvedValue(30);
    expect((await saveItemAction(null, item)).ok).toBe(false);
    expect(items.create).not.toHaveBeenCalled();
    expect((await saveItemAction("i1", item)).ok).toBe(true);
  });
});

describe("plan settings", () => {
  it("saves the household's one plan", async () => {
    await savePlanSettingsAction(planSettings);
    expect(plan.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { householdId: "h1" },
        update: expect.objectContaining({ annualSpending: 60_000, planToAge: 95 }),
      }),
    );
  });

  it.each([
    ["no spending", { annualSpending: 0 }],
    ["a tax allowance over 50", { taxAllowancePercent: 51 }],
    ["a survivor spending share over 100", { survivorSpendingPercent: 101 }],
    ["healthcare growth over 10", { healthcareGrowth: 11 }],
    ["a cut over 100", { ssCutPercent: 101 }],
    ["a cut before this year", { ssCutStartYear: 2000 }],
    ["a cut after 2100", { ssCutStartYear: 2101 }],
    ["volatility over 40", { volatility: 41 }],
    ["a plan-to age under 70", { planToAge: 69 }],
    ["a plan-to age over 110", { planToAge: 111 }],
  ])("rejects %s", async (_, change) => {
    expect((await savePlanSettingsAction({ ...planSettings, ...change })).ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("checks the cut's start against the user's year, and only when there is a cut", async () => {
    today.value = "2034-01-01";
    expect((await savePlanSettingsAction({ ...planSettings, ssCutPercent: 22 })).ok).toBe(false);
    expect((await savePlanSettingsAction({ ...planSettings, ssCutPercent: 0 })).ok).toBe(true);
    today.value = "2033-12-31";
    expect((await savePlanSettingsAction({ ...planSettings, ssCutPercent: 22 })).ok).toBe(true);
  });

  it("keeps a cut already in place once its year has passed, but not a newly chosen past year", async () => {
    const cutError = { ok: false, error: "The Social Security cut can't start before this year." };
    today.value = "2034-01-01";
    plan.findUnique.mockResolvedValue({ ssCutPercent: 22, ssCutStartYear: 2033 } as never);
    expect(await savePlanSettingsAction(planSettings)).toEqual({ ok: true });
    expect(await savePlanSettingsAction({ ...planSettings, ssCutPercent: 30 })).toEqual({ ok: true });
    expect(await savePlanSettingsAction({ ...planSettings, ssCutStartYear: 2032 })).toEqual(cutError);
    // Turning a cut on is a new choice, even with the year it last had.
    plan.findUnique.mockResolvedValue({ ssCutPercent: 0, ssCutStartYear: 2033 } as never);
    expect(await savePlanSettingsAction(planSettings)).toEqual(cutError);
  });

  it("needs a plan-to age above the youngest person's age", async () => {
    // Youngest born 1956 is 70 in 2026.
    people.findMany.mockResolvedValue([{ birthYear: 1950 }, { birthYear: 1956 }] as never);
    expect((await savePlanSettingsAction({ ...planSettings, planToAge: 70 })).ok).toBe(false);
    expect((await savePlanSettingsAction({ ...planSettings, planToAge: 71 })).ok).toBe(true);
  });

  it("records when the converted values were confirmed", async () => {
    await confirmReviewAction();
    expect(plan.updateMany).toHaveBeenCalledWith({
      where: { householdId: "h1" },
      data: { reviewedAt: expect.any(Date) },
    });
  });
});

describe("first-time setup", () => {
  const [account1] = setup.accounts;
  const linked = { ...person, userId: "u1" };

  it.each([
    ["no people", { people: [] }, "Add at least one person."],
    ["a birth year in the future", { people: [{ ...person, birthYear: 2027 }] }, "Birth year can't be in the future."],
    ["a blank salary", { people: [{ ...person, salary: "" }] }, "Salary must be an amount, like 1,200."],
    ["one login for two people", { people: [linked, linked] }, "Each login can be linked to one person."],
    ["a workplace plan with no owner", { accounts: [{ ...account1, owner: null }] }, "Choose who owns Work plan."],
    ["an owner who isn't in the list", { accounts: [{ ...account1, owner: 2 }] }, "Choose who owns Work plan."],
    ["blank spending", { settings: { ...planSettings, annualSpending: "" } }, "Yearly spending must be an amount, like 1,200."],
    ["a plan-to age already reached", { people: [{ ...person, birthYear: 1920 }] }, "The plan-to age must be above the youngest person's age, 106."],
    ["a cut starting in the past", { settings: { ...planSettings, ssCutStartYear: 2020 } }, "The Social Security cut can't start before this year."],
    [
      "a blank match",
      { matches: [{ financialAccountId: "a1", tiers: [{ matchPercent: "", upToPercentOfSalary: 3 }] }] },
      "The match must be a number from 0 to 500.",
    ],
  ])("rejects %s", async (_, over, error) => {
    expect(await finishSetupAction({ ...setup, ...over })).toEqual({ ok: false, error });
  });

  it("rejects an account that is a debt", async () => {
    account.findMany.mockResolvedValue([{ id: "a1", name: "Loan", type: "LOAN" }] as never);
    expect((await finishSetupAction(setup)).ok).toBe(false);
  });

  // The version before this one reads it from the plan, so going back still works.
  it("also saves the first person's birth year on the plan", async () => {
    const people = [{ ...person, birthYear: 1981 }, { ...person, name: "Alex", birthYear: 1985 }];
    expect((await finishSetupAction({ ...setup, people })).ok).toBe(true);
    const { create, update } = plan.upsert.mock.calls[0][0];
    expect(create.birthYear).toBe(1981);
    expect(update.birthYear).toBe(1981);
  });

  it("lets a left-out account have no owner", async () => {
    const accounts = [{ ...account1, owner: null, included: false }];
    expect(await finishSetupAction({ ...setup, accounts })).toMatchObject({ ok: true });
  });
});

describe("audit summaries", () => {
  it("never carry an amount", async () => {
    await savePersonAction(null, person);
    await savePersonAction("p1", person);
    // People type amounts into names too.
    await saveItemAction(null, { ...item, name: "Pension 987,654" });
    await saveItemAction("i1", item);
    await deleteItemAction("i1");
    await savePlanSettingsAction(planSettings);
    await saveAccountSettingsAction("a1", { ...accountSettings, kind: "ROTH_IRA", rothContributions: 456_789 });
    await deletePersonAction("p1");
    await finishSetupAction(setup);
    for (const [entry] of audit.mock.calls) expect(entry.summary).not.toMatch(/\d/);
    expect(audit).toHaveBeenCalledTimes(9);
  });
});
