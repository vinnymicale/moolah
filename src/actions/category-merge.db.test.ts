import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { makeHousehold, resetDb } from "@/test/db";
import { parseISODay } from "@/lib/dates";

const session = { userId: "" };
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: async () => session }));
vi.mock("@/lib/user-tz", async (original) => ({
  ...(await original<typeof import("@/lib/user-tz")>()),
  userTodayISO: async () => "2026-12-21",
}));

import { mergeCategoriesAction } from "./categories";

let householdId: string;
let userId: string;
let dining: string;
let food: string;
let home: string;

beforeEach(async () => {
  await resetDb();
  ({ householdId, userId } = await makeHousehold());
  session.userId = userId;
  const cat = (name: string, kind: "INCOME" | "EXPENSE" = "EXPENSE") =>
    prisma.category.create({ data: { householdId, name, kind } });
  dining = (await cat("Dining Out")).id;
  food = (await cat("Food")).id;
  home = (await cat("Home")).id;
});

const txn = (data: object) =>
  prisma.transaction.create({
    data: { householdId, type: "EXPENSE", amount: 100, date: parseISODay("2026-12-10"), description: "Lunch", ...data },
    include: { splits: true },
  });
const get = (id: string) => prisma.transaction.findUniqueOrThrow({ where: { id }, include: { splits: true } });
const merge = async (source = dining, target = food) =>
  expect(await mergeCategoriesAction(source, target)).toEqual({ ok: true });

describe("merging a category", () => {
  it("moves its transactions and deletes it", async () => {
    const t = await txn({ categoryId: dining });
    await merge();
    expect((await get(t.id)).categoryId).toBe(food);
    expect(await prisma.category.findUnique({ where: { id: dining } })).toBeNull();
  });

  it("combines split parts that end up in the same category", async () => {
    const three = await txn({
      splits: { create: [{ categoryId: dining, amount: 20 }, { categoryId: food, amount: 30 }, { categoryId: home, amount: 50 }] },
    });
    const two = await txn({ splits: { create: [{ categoryId: dining, amount: 40 }, { categoryId: food, amount: 60 }] } });
    await merge();
    const parts = (await get(three.id)).splits.map((s) => [s.categoryId, Number(s.amount)]);
    expect(parts).toHaveLength(2);
    expect(parts).toContainEqual([food, 50]);
    // Nothing left to split.
    expect(await get(two.id)).toMatchObject({ categoryId: food, splits: [] });
  });

  it("adds budgets together where both had one", async () => {
    const budget = (categoryId: string, month: string, limit: number) =>
      prisma.budget.create({ data: { householdId, categoryId, month: parseISODay(month), limit } });
    await budget(dining, "2026-11-01", 50);
    await budget(dining, "2026-12-01", 60);
    await budget(food, "2026-12-01", 200);
    await merge();
    const rows = await prisma.budget.findMany({ orderBy: { month: "asc" } });
    expect(rows.map((b) => [b.categoryId, Number(b.limit)])).toEqual([[food, 50], [food, 260]]);
  });

  it("updates rules, recurring items, subcategories and saved filters", async () => {
    await prisma.rule.create({
      data: { householdId, priority: 0, conditions: [], actions: [{ type: "setCategory", categoryId: dining }] },
    });
    await prisma.recurringRule.create({
      data: {
        householdId, description: "Meal kit",
        versions: { create: {
          type: "EXPENSE", amount: 60, frequency: "WEEKLY", categoryId: dining,
          startDate: parseISODay("2026-01-01"), effectiveFrom: parseISODay("2026-01-01"),
        } },
      },
    });
    const child = await prisma.category.create({ data: { householdId, name: "Cafes", kind: "EXPENSE", parentId: dining } });
    await prisma.savedFilter.create({ data: { userId, name: "Eating", filter: { cats: [dining, food] } } });
    await merge();
    expect((await prisma.rule.findFirstOrThrow()).actions).toEqual([{ type: "setCategory", categoryId: food }]);
    expect((await prisma.recurringRuleVersion.findFirstOrThrow()).categoryId).toBe(food);
    expect((await prisma.category.findUniqueOrThrow({ where: { id: child.id } })).parentId).toBe(food);
    expect((await prisma.savedFilter.findFirstOrThrow()).filter).toMatchObject({ cats: [food] });
  });

  it("can fold a category into its own subcategory", async () => {
    await prisma.category.update({ where: { id: food }, data: { parentId: dining } });
    await merge();
    expect((await prisma.category.findUniqueOrThrow({ where: { id: food } })).parentId).toBeNull();
  });

  it("remembers the old name, including ones merged earlier", async () => {
    await merge();
    await merge(food, home);
    expect((await prisma.category.findUniqueOrThrow({ where: { id: home } })).aliases.sort()).toEqual(["Dining Out", "Food"]);
  });

  it("refuses itself, another kind, and another household's", async () => {
    const pay = await prisma.category.create({ data: { householdId, name: "Pay", kind: "INCOME" } });
    const other = await makeHousehold("Other");
    const theirs = await prisma.category.create({ data: { householdId: other.householdId, name: "Food", kind: "EXPENSE" } });
    for (const target of [dining, pay.id, theirs.id]) {
      expect(await mergeCategoriesAction(dining, target)).toMatchObject({ ok: false });
    }
    expect(await prisma.category.count()).toBe(5);
  });
});
