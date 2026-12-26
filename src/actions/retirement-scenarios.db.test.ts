// @vitest-environment node
import { hash } from "bcryptjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyScenarioAction,
  deleteScenarioAction,
  saveScenarioAction,
} from "@/actions/retirement-scenarios";
import type { HouseholdRole } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getRetirementPlanView } from "@/lib/queries/retirement-plan";
import { planBasis, type ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { makeHousehold, resetDb } from "@/test/db";

const session = { userId: "" };

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(to), { digest: `NEXT_REDIRECT;${to}` });
  },
}));
vi.mock("@/auth", () => ({
  auth: async () => ({ user: { id: session.userId } }),
  signIn: vi.fn(),
}));
vi.mock("@/lib/user-tz", () => ({ userTodayISO: async () => "2026-12-21" }));

let householdId: string;
let ownerId: string;
let personId: string;
let itemId: string;
let keptItemId: string;

async function join(role: HouseholdRole) {
  const user = await prisma.user.create({
    data: {
      email: `${role.toLowerCase()}@local.moolah`,
      name: role,
      passwordHash: await hash("password123", 4),
      membership: { create: { householdId, role } },
    },
  });
  session.userId = user.id;
}

beforeEach(async () => {
  await resetDb();
  vi.spyOn(console, "error").mockImplementation(() => {});
  ({ householdId, userId: ownerId } = await makeHousehold());
  session.userId = ownerId;

  await prisma.retirementPlan.create({
    data: { householdId, birthYear: 1990, annualSpending: 60_000, completedAt: new Date(), convertedAt: new Date() },
  });
  await prisma.financialAccount.create({ data: { householdId, name: "IRA", type: "RETIREMENT", currentBalance: 1000 } });
  const person = await prisma.retirementPerson.create({
    data: { householdId, name: "Sam", birthYear: 1990 },
  });
  personId = person.id;
  const addItem = (name: string) =>
    prisma.retirementItem.create({
      data: {
        householdId,
        personId,
        name,
        kind: "cost",
        annualAmount: 1000,
        start: { type: "retirement" },
        end: { type: "never" },
      },
    });
  itemId = (await addItem("Boat")).id;
  keptItemId = (await addItem("Travel")).id;
});

const savedPlan = () => prisma.retirementPlan.findUniqueOrThrow({ where: { householdId } });
const savedPerson = () => prisma.retirementPerson.findUniqueOrThrow({ where: { id: personId } });
const itemIds = async () =>
  (await prisma.retirementItem.findMany({ where: { householdId }, select: { id: true } }))
    .map((i) => i.id)
    .sort();

const overrides = () => ({
  people: { [personId]: { retireAge: 60 } },
  items: { [itemId]: false },
  annualSpending: 45_000,
});

/** What the page would send, from the plan as it is now. */
async function shownBasis(changes: ScenarioOverrides) {
  const access = { canManage: true, canViewAccounts: true, canViewTransactions: true };
  const { input } = await getRetirementPlanView({ householdId, todayISO: "2026-12-21", viewerId: ownerId, ...access });
  if (!input) throw new Error("the plan isn't ready");
  return planBasis(input, changes);
}
const apply = async (changes: ScenarioOverrides) => applyScenarioAction(changes, await shownBasis(changes));
const planChanged = { ok: false, error: "The plan has changed. Check the changes again." };

describe("retirement scenarios", () => {
  it("can't be saved, deleted or applied by a view-only member", async () => {
    const saved = await saveScenarioAction(null, { name: "Owner's", overrides: {} });
    if (!saved.ok) throw new Error(saved.error);
    await join("VIEWER");

    expect((await saveScenarioAction(null, { name: "Theirs", overrides: {} })).ok).toBe(false);
    expect((await saveScenarioAction(saved.data, { name: "Renamed", overrides: {} })).ok).toBe(
      false,
    );
    expect((await deleteScenarioAction(saved.data!.id)).ok).toBe(false);
    expect((await apply(overrides())).ok).toBe(false);

    const rows = await prisma.retirementScenario.findMany();
    expect(rows.map((r) => r.name)).toEqual(["Owner's"]);
    expect(Number((await savedPlan()).annualSpending)).toBe(60_000);
    expect(await itemIds()).toHaveLength(2);
  });

  it("lets a member edit a scenario the owner made", async () => {
    const saved = await saveScenarioAction(null, { name: "Owner's", overrides: {} });
    if (!saved.ok) throw new Error(saved.error);
    await join("MEMBER");

    const edited = await saveScenarioAction(saved.data, {
      name: "Ours",
      overrides: overrides(),
    });
    expect(edited).toMatchObject({ ok: true, data: { id: saved.data!.id } });
    const row = await prisma.retirementScenario.findUniqueOrThrow({
      where: { id: saved.data!.id },
    });
    expect(row).toMatchObject({ name: "Ours", createdById: ownerId, overrides: overrides() });

    expect((await deleteScenarioAction(row.id)).ok).toBe(true);
    expect(await prisma.retirementScenario.count()).toBe(0);
  });

  it("lets only the first of two people save over the same version", async () => {
    const saved = await saveScenarioAction(null, { name: "Plan B", overrides: {} });
    if (!saved.ok) throw new Error(saved.error);
    const save = (annualSpending: number) =>
      saveScenarioAction(saved.data, { name: "Plan B", overrides: { annualSpending } });
    const first = await save(50_000);
    if (!first.ok) throw new Error(first.error);
    const second = await save(40_000);
    expect(second.ok ? "" : second.error).toMatch(/^Someone else changed this scenario\./);
    expect((await prisma.retirementScenario.findFirstOrThrow()).overrides).toEqual({ annualSpending: 50_000 });

    // The version handed back is good for the next save.
    expect((await saveScenarioAction(first.data, { name: "Plan B", overrides: {} })).ok).toBe(true);
    await prisma.retirementScenario.deleteMany();
    expect(await saveScenarioAction(first.data, { name: "Plan B", overrides: {} })).toEqual({
      ok: false,
      error: "Someone deleted this scenario. Use Save as new to keep your changes.",
    });
  });

  it("rejects a second scenario with the same name", async () => {
    await saveScenarioAction(null, { name: "Plan B", overrides: {} });
    expect(await saveScenarioAction(null, { name: "Plan B", overrides: {} })).toEqual({
      ok: false,
      error: "You already have a scenario with that name.",
    });
  });

  it("gives the same message to the loser of two saves at once", async () => {
    const save = () => saveScenarioAction(null, { name: "Plan B", overrides: {} });
    const results = await Promise.all([save(), save()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({
      ok: false,
      error: "You already have a scenario with that name.",
    });
  });

  it("applies to the plan", async () => {
    expect(await apply(overrides())).toEqual({ ok: true, data: { applied: true } });
    expect((await savedPerson()).retireAge).toBe(60);
    expect(Number((await savedPlan()).annualSpending)).toBe(45_000);
    expect(await itemIds()).toEqual([keptItemId]);
  });

  it.each<[string, () => Promise<unknown>, () => ScenarioOverrides]>([
    [
      "spending",
      () => prisma.retirementPlan.update({ where: { householdId }, data: { annualSpending: 61_000 } }),
      overrides,
    ],
    [
      "the item's name",
      () => prisma.retirementItem.update({ where: { id: itemId }, data: { name: "Pension" } }),
      overrides,
    ],
    [
      "the year of a cut that is off",
      () => prisma.retirementPlan.update({ where: { householdId }, data: { ssCutStartYear: 2040 } }),
      () => ({ ssCutPercent: 22 }),
    ],
  ])("writes nothing once someone has changed %s", async (_, change, changes) => {
    const basis = await shownBasis(changes());
    await change();
    expect(await applyScenarioAction(changes(), basis)).toEqual(planChanged);
    expect((await savedPerson()).retireAge).toBe(65);
    expect(Number((await savedPlan()).ssCutPercent)).toBe(0);
    expect(await itemIds()).toHaveLength(2);
  });

  it("applies only one of two scenarios sent at once", async () => {
    const [a, b] = [{ annualSpending: 45_000 }, { annualSpending: 50_000 }];
    const bases = [await shownBasis(a), await shownBasis(b)];
    const results = await Promise.all([applyScenarioAction(a, bases[0]), applyScenarioAction(b, bases[1])]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual(planChanged);
  });

  it("can't reach another household's person or item", async () => {
    const { householdId: otherId } = await makeHousehold("Neighbor");
    const theirs = await prisma.retirementPerson.create({
      data: { householdId: otherId, name: "Alex", birthYear: 1985 },
    });
    const theirItem = await prisma.retirementItem.create({
      data: {
        householdId: otherId,
        personId: theirs.id,
        name: "Cabin",
        kind: "cost",
        annualAmount: 1000,
        start: { type: "retirement" },
        end: { type: "never" },
      },
    });

    for (const sneaky of [
      { people: { [theirs.id]: { retireAge: 60 } } },
      { items: { [theirItem.id]: false } },
    ]) {
      expect((await saveScenarioAction(null, { name: "Sneaky", overrides: sneaky })).ok).toBe(false);
      expect((await apply(sneaky)).ok).toBe(false);
    }

    expect(await prisma.retirementScenario.count()).toBe(0);
    expect(
      await prisma.retirementPerson.findUniqueOrThrow({ where: { id: theirs.id } }),
    ).toMatchObject({ retireAge: 65 });
    expect(await prisma.retirementItem.count({ where: { id: theirItem.id } })).toBe(1);
  });

  it("leaves contribution schedules alone, even when told to stop contributing", async () => {
    const account = await prisma.financialAccount.create({
      data: { householdId, name: "Work plan", type: "RETIREMENT" },
    });
    const before = await prisma.contributionSchedule.create({
      data: {
        householdId,
        financialAccountId: account.id,
        amount: 500,
        source: "EMPLOYEE_PRETAX",
        frequency: "MONTHLY",
        startDate: new Date("2026-01-01"),
      },
    });

    const result = await apply({
      ...overrides(),
      stopContributing: true,
      extraMonthlySavings: 200,
    });

    expect(result).toEqual({ ok: true, data: { applied: true } });
    expect(await prisma.contributionSchedule.findMany()).toEqual([before]);
  });

  it("changes nothing when part of the apply fails", async () => {
    // The plan is written after the people, so a failure there has something to undo.
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "RetirementPlan" ADD CONSTRAINT "test_fail" CHECK ("annualSpending" <> 45000)`,
    );
    try {
      expect((await apply(overrides())).ok).toBe(false);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "RetirementPlan" DROP CONSTRAINT "test_fail"`);
    }
    expect((await savedPerson()).retireAge).toBe(65);
    expect(Number((await savedPlan()).annualSpending)).toBe(60_000);
    expect(await itemIds()).toHaveLength(2);
  });
});
