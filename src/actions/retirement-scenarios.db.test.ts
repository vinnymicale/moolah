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

  await prisma.retirementPlan.create({ data: { householdId, annualSpending: 60_000 } });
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

describe("retirement scenarios", () => {
  it("can't be saved, deleted or applied by a view-only member", async () => {
    const saved = await saveScenarioAction(null, { name: "Owner's", overrides: {} });
    if (!saved.ok) throw new Error(saved.error);
    await join("VIEWER");

    expect((await saveScenarioAction(null, { name: "Theirs", overrides: {} })).ok).toBe(false);
    expect((await saveScenarioAction(saved.data!.id, { name: "Renamed", overrides: {} })).ok).toBe(
      false,
    );
    expect((await deleteScenarioAction(saved.data!.id)).ok).toBe(false);
    expect((await applyScenarioAction(overrides())).ok).toBe(false);

    const rows = await prisma.retirementScenario.findMany();
    expect(rows.map((r) => r.name)).toEqual(["Owner's"]);
    expect(Number((await savedPlan()).annualSpending)).toBe(60_000);
    expect(await itemIds()).toHaveLength(2);
  });

  it("lets a member edit a scenario the owner made", async () => {
    const saved = await saveScenarioAction(null, { name: "Owner's", overrides: {} });
    if (!saved.ok) throw new Error(saved.error);
    await join("MEMBER");

    const edited = await saveScenarioAction(saved.data!.id, {
      name: "Ours",
      overrides: overrides(),
    });
    expect(edited).toEqual({ ok: true, data: { id: saved.data!.id } });
    const row = await prisma.retirementScenario.findUniqueOrThrow({
      where: { id: saved.data!.id },
    });
    expect(row).toMatchObject({ name: "Ours", createdById: ownerId, overrides: overrides() });

    expect((await deleteScenarioAction(row.id)).ok).toBe(true);
    expect(await prisma.retirementScenario.count()).toBe(0);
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
    expect(await applyScenarioAction(overrides())).toEqual({ ok: true });
    expect((await savedPerson()).retireAge).toBe(60);
    expect(Number((await savedPlan()).annualSpending)).toBe(45_000);
    expect(await itemIds()).toEqual([keptItemId]);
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
      expect((await applyScenarioAction(sneaky)).ok).toBe(false);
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

    const result = await applyScenarioAction({
      ...overrides(),
      stopContributing: true,
      extraMonthlySavings: 200,
    });

    expect(result).toEqual({ ok: true });
    expect(await prisma.contributionSchedule.findMany()).toEqual([before]);
  });

  it("changes nothing when part of the apply fails", async () => {
    // The plan is written after the people, so a failure there has something to undo.
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "RetirementPlan" ADD CONSTRAINT "test_fail" CHECK ("annualSpending" <> 45000)`,
    );
    try {
      expect((await applyScenarioAction(overrides())).ok).toBe(false);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "RetirementPlan" DROP CONSTRAINT "test_fail"`);
    }
    expect((await savedPerson()).retireAge).toBe(65);
    expect(Number((await savedPlan()).annualSpending)).toBe(60_000);
    expect(await itemIds()).toHaveLength(2);
  });
});
