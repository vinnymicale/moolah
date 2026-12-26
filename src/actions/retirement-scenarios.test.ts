import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyScenarioAction,
  deleteScenarioAction,
  saveScenarioAction,
} from "@/actions/retirement-scenarios";
import { recordAudit } from "@/lib/audit";
import { requireCapability } from "@/lib/household";
import { prisma } from "@/lib/prisma";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/household", () => ({ requireCapability: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));

vi.mock("@/lib/user-tz", () => ({ userTodayISO: async () => "2026-12-21" }));

const demoMode = { value: false };
vi.mock("@/lib/demo-guard", () => ({ isDemoMode: () => demoMode.value }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(),
    retirementScenario: {
      findFirst: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    retirementPerson: { findMany: vi.fn(), update: vi.fn() },
    retirementItem: { findMany: vi.fn(), deleteMany: vi.fn() },
    retirementPlan: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

const householdMock = vi.mocked(requireCapability);
const scenario = vi.mocked(prisma.retirementScenario);
const person = vi.mocked(prisma.retirementPerson);
const item = vi.mocked(prisma.retirementItem);
const plan = vi.mocked(prisma.retirementPlan);

const writes = () => [
  scenario.create,
  scenario.update,
  scenario.delete,
  person.update,
  item.deleteMany,
  plan.update,
];

// Answers an `id in [...]` lookup with whichever of those ids the household owns.
const ownedOf = (owned: string[]) =>
  (async (args: { where: { id: { in: string[] } } }) =>
    args.where.id.in.filter((id) => owned.includes(id)).map((id) => ({ id }))) as never;

beforeEach(() => {
  vi.clearAllMocks();
  demoMode.value = false;
  householdMock.mockResolvedValue({ userId: "u1", householdId: "h1" } as Awaited<
    ReturnType<typeof requireCapability>
  >);
  vi.mocked(prisma.$transaction).mockImplementation((async (fn: (tx: typeof prisma) => unknown) =>
    fn(prisma)) as never);
  scenario.findFirst.mockResolvedValue(null);
  scenario.count.mockResolvedValue(0);
  scenario.create.mockResolvedValue({ id: "s1" } as never);
  person.findMany.mockImplementation(ownedOf(["p1"]));
  item.findMany.mockImplementation(ownedOf(["i1", "i2"]));
  plan.findUnique.mockResolvedValue({ ssCutPercent: 0, ssCutStartYear: 2033 } as never);
});

const audited = () => vi.mocked(recordAudit).mock.calls[0]![0];

// Finds "scenario with this id" without also answering the duplicate-name lookup.
const existing = (row: { id: string; name: string }) =>
  scenario.findFirst.mockImplementation((async (args: { where: { id?: unknown; name?: string } }) =>
    args.where.name === undefined ? row : null) as never);

const everyAction = [
  [
    "save",
    () => saveScenarioAction(null, { name: "Retire early", overrides: {} }),
    "retirement.scenario.save",
  ],
  ["delete", () => deleteScenarioAction("s1"), "retirement.scenario.delete"],
  ["apply", () => applyScenarioAction({ annualSpending: 50_000 }), "retirement.scenario.apply"],
] as const;

describe.each(everyAction)("%s", (_, act, auditAction) => {
  beforeEach(() => {
    existing({ id: "s1", name: "Plan B" });
  });

  it("does nothing in demo mode", async () => {
    demoMode.value = true;
    expect((await act()).ok).toBe(true);
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("needs permission to manage retirement, and leaves an audit entry", async () => {
    expect((await act()).ok).toBe(true);
    expect(householdMock).toHaveBeenCalledWith("MANAGE_RETIREMENT");
    expect(audited()).toMatchObject({ householdId: "h1", actorId: "u1", action: auditAction });
  });
});

describe("saveScenarioAction", () => {
  it("creates a scenario credited to the person saving it", async () => {
    const overrides = { people: { p1: { retireAge: 60 } }, items: { i1: false } };
    expect(await saveScenarioAction(null, { name: "  Retire early  ", overrides })).toEqual({
      ok: true,
      data: { id: "s1" },
    });
    expect(scenario.create).toHaveBeenCalledWith({
      data: { householdId: "h1", createdById: "u1", name: "Retire early", overrides },
    });
  });

  it("keeps the name out of the audit log, since names often hold amounts", async () => {
    await saveScenarioAction(null, { name: "Save $500 more a month", overrides: {} });
    expect(audited().summary).toBe("Saved a retirement scenario");
  });

  it.each([
    ["creating", null, scenario.create],
    ["renaming", "s1", scenario.update],
  ])("says the name is taken when %s loses a race for it", async (_, id, write) => {
    existing({ id: "s1", name: "Plan B" });
    write.mockRejectedValueOnce(Object.assign(new Error("Unique constraint"), { code: "P2002" }));
    expect(await saveScenarioAction(id, { name: "Plan B", overrides: {} })).toEqual({
      ok: false,
      error: "You already have a scenario with that name.",
    });
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it.each([
    [{ annualSpending: 0.001 }, "Yearly spending must be at least 0.01."],
    [{ people: { p1: { retireAge: 12 } } }, "Retirement age must be a whole number from 30 to 100."],
    [{ people: { p1: { healthcarePre65: 1e15 } } }, "Healthcare before 65 must be less than 1 trillion."],
    [{ ssCutStartYear: 1800 }, "The cut's first year must be a whole number from 1900 to 2100."],
  ])("won't save %j, which could never be applied", async (overrides, error) => {
    expect(await saveScenarioAction(null, { name: "Plan B", overrides })).toEqual({
      ok: false,
      error,
    });
    expect(scenario.create).not.toHaveBeenCalled();
  });

  it("updates an existing scenario without changing who made it", async () => {
    existing({ id: "s1", name: "Old name" });
    const result = await saveScenarioAction("s1", { name: "New name", overrides: {} });
    expect(result).toEqual({ ok: true, data: { id: "s1" } });
    expect(scenario.update).toHaveBeenCalledWith({
      where: { id: "s1", householdId: "h1" },
      data: { name: "New name", overrides: {} },
    });
    expect(scenario.create).not.toHaveBeenCalled();
  });

  it.each(["", "   ", "x".repeat(61)])("rejects the name %j", async (name) => {
    expect((await saveScenarioAction(null, { name, overrides: {} })).ok).toBe(false);
    expect(scenario.create).not.toHaveBeenCalled();
  });

  it("says so when the name is taken", async () => {
    scenario.findFirst.mockResolvedValue({ id: "other" } as never);
    expect(await saveScenarioAction(null, { name: "Plan B", overrides: {} })).toEqual({
      ok: false,
      error: "You already have a scenario with that name.",
    });
    expect(scenario.create).not.toHaveBeenCalled();
  });

  it("stops at 20 scenarios, though one of them can still be edited", async () => {
    scenario.count.mockResolvedValue(20);
    const created = await saveScenarioAction(null, { name: "One more", overrides: {} });
    expect(created.ok).toBe(false);
    expect(scenario.create).not.toHaveBeenCalled();

    existing({ id: "s1", name: "Plan B" });
    expect((await saveScenarioAction("s1", { name: "Plan B", overrides: {} })).ok).toBe(true);
  });
});

describe("deleteScenarioAction", () => {
  it("deletes only within the household, and logs no name", async () => {
    existing({ id: "s1", name: "Save $500 more a month" });
    expect(await deleteScenarioAction("s1")).toEqual({ ok: true });
    expect(scenario.delete).toHaveBeenCalledWith({ where: { id: "s1", householdId: "h1" } });
    expect(audited().summary).toBe("Deleted a retirement scenario");
  });
});

describe("another household's ids", () => {
  it.each([
    ["a person", { people: { theirs: { retireAge: 60 } } }],
    ["an item", { items: { theirs: false } }],
  ])("rejects %s on save and on apply", async (_, overrides) => {
    expect((await saveScenarioAction(null, { name: "Sneaky", overrides })).ok).toBe(false);
    expect((await applyScenarioAction(overrides)).ok).toBe(false);
    const lookups = [...person.findMany.mock.calls, ...item.findMany.mock.calls];
    expect(lookups).toHaveLength(2);
    for (const [args] of lookups) expect(args?.where).toMatchObject({ householdId: "h1" });
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });

  it("won't edit or delete their scenario", async () => {
    expect((await saveScenarioAction("theirs", { name: "Mine now", overrides: {} })).ok).toBe(false);
    expect((await deleteScenarioAction("theirs")).ok).toBe(false);
    for (const [args] of scenario.findFirst.mock.calls) {
      expect(args?.where).toMatchObject({ id: "theirs", householdId: "h1" });
    }
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });
});

describe("applyScenarioAction", () => {
  it("writes people, settings and switched-off items, and ignores the what-ifs", async () => {
    const result = await applyScenarioAction({
      people: { p1: { retireAge: 60, claimAge: 70, healthcarePre65: 12_000 } },
      items: { i1: false, i2: true },
      extraMonthlySavings: 500,
      stopContributing: true,
      annualSpending: 50_000,
      expectedReturn: 5,
    });
    expect(result).toEqual({ ok: true });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(person.update).toHaveBeenCalledWith({
      where: { id: "p1", householdId: "h1" },
      data: { retireAge: 60, claimAge: 70, healthcarePre65: 12_000 },
    });
    expect(plan.update).toHaveBeenCalledWith({
      where: { householdId: "h1" },
      data: { annualSpending: 50_000, expectedReturn: 5 },
    });
    expect(item.deleteMany).toHaveBeenCalledWith({
      where: { householdId: "h1", id: { in: ["i1"] } },
    });
    expect(audited().summary).toBe(
      "Applied a scenario to the retirement plan and removed switched-off items",
    );
  });

  it.each([
    ["yearly spending under a cent", { annualSpending: 0.001 }],
    ["healthcare too large to store", { people: { p1: { healthcarePre65: 1e15 } } }],
    ["a cut year before 1900", { ssCutStartYear: 1800 }],
    ["an age out of range", { people: { p1: { retireAge: 12 } } }],
  ])("applies the form's rules to %s", async (_, overrides) => {
    expect((await applyScenarioAction(overrides)).ok).toBe(false);
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });

  it("doesn't mention removed items when nothing was switched off", async () => {
    await applyScenarioAction({ items: { i2: true }, annualSpending: 50_000 });
    expect(audited().summary).toBe("Applied a scenario to the retirement plan");
  });

  it("reads the saved cut inside the transaction that writes it", async () => {
    // A transaction client that sees a different plan from the one outside it.
    const tx = {
      ...prisma,
      retirementPlan: {
        findUnique: vi.fn(async () => ({ ssCutPercent: 0, ssCutStartYear: 2020 })),
        update: vi.fn(),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation((async (fn: (client: unknown) => unknown) =>
      fn(tx)) as never);
    expect((await applyScenarioAction({ ssCutPercent: 20 })).ok).toBe(false);
    expect(tx.retirementPlan.findUnique).toHaveBeenCalled();
    expect(plan.findUnique).not.toHaveBeenCalled();
  });

  const cutError = { ok: false, error: "The Social Security cut can't start before this year." };

  it("won't add a cut to a saved start year that has passed", async () => {
    plan.findUnique.mockResolvedValue({ ssCutPercent: 0, ssCutStartYear: 2020 } as never);
    expect(await applyScenarioAction({ ssCutPercent: 20 })).toEqual(cutError);
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });

  it("won't move the saved cut to a past year", async () => {
    plan.findUnique.mockResolvedValue({ ssCutPercent: 20, ssCutStartYear: 2033 } as never);
    expect(await applyScenarioAction({ ssCutStartYear: 2025 })).toEqual(cutError);
  });

  it("changes the size of a cut whose saved year has passed", async () => {
    plan.findUnique.mockResolvedValue({ ssCutPercent: 20, ssCutStartYear: 2020 } as never);
    expect(await applyScenarioAction({ ssCutPercent: 30 })).toEqual({ ok: true });
    expect(await applyScenarioAction({ ssCutPercent: 30, ssCutStartYear: 2020 })).toEqual({ ok: true });
    expect(await applyScenarioAction({ ssCutPercent: 30, ssCutStartYear: 2021 })).toEqual(cutError);
  });

  it("allows a past start year when the scenario turns the cut off", async () => {
    plan.findUnique.mockResolvedValue({ ssCutPercent: 20, ssCutStartYear: 2020 } as never);
    expect(await applyScenarioAction({ ssCutPercent: 0 })).toEqual({ ok: true });
  });

  it("needs a saved plan", async () => {
    plan.findUnique.mockResolvedValue(null);
    expect((await applyScenarioAction({ annualSpending: 50_000 })).ok).toBe(false);
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });
});
