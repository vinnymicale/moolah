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

import { EMPTY_TRANSACTION_FILTERS, getBudgetMonth, getTransactionsPage } from "@/lib/queries";
import { createTransactionAction, convertToRecurringAction, updateTransactionAction } from "./transactions";
import { getTopMerchants } from "@/lib/queries";
import { newMerchant } from "@/lib/notifications/triggers/new-merchant";
import { noSpendStreak } from "@/lib/notifications/triggers/no-spend-streak";
import { analyzeImportAction } from "./import";

let householdId: string;
let food: string;
let home: string;

beforeEach(async () => {
  await resetDb();
  const h = await makeHousehold();
  householdId = h.householdId;
  session.userId = h.userId;
  const cat = (name: string) => prisma.category.create({ data: { householdId, name, kind: "EXPENSE" } });
  food = (await cat("Food")).id;
  home = (await cat("Home")).id;
});

const input = (over: object = {}) => ({
  type: "EXPENSE" as const, amount: 100, date: "2026-12-10", description: "Costco", categoryId: food, ...over,
});
const save = async (over: object = {}) => {
  const res = await createTransactionAction(input(over));
  expect(res).toMatchObject({ ok: true });
  return res.id!;
};
const page = (amount: { min: number | null; max: number | null } | null = null) =>
  getTransactionsPage(householdId, "2026-12-01", "2026-12-31", { ...EMPTY_TRANSACTION_FILTERS, amount });

it("a refund lowers what was spent in its category and isn't income", async () => {
  await save();
  await save({ amount: 30, refund: true });
  const budget = await getBudgetMonth(householdId, "2026-12");
  expect(budget.find((l) => l.categoryId === food)!.actual).toBe(70);
  expect(await page()).toMatchObject({ income: 0, expense: 70, total: 2 });
});

it("a refund can be split across categories", async () => {
  const splits = [{ categoryId: food, amount: 20 }, { categoryId: home, amount: 10 }];
  const id = await save({ amount: 30, refund: true, categoryId: null, splits });
  const parts = await prisma.transactionSplit.findMany({ where: { transactionId: id } });
  expect(parts.map((p) => Number(p.amount)).sort((a, b) => a - b)).toEqual([-20, -10]);
});

it("the amount filter finds a refund by the amount shown", async () => {
  await save({ amount: 30, refund: true });
  await save({ amount: 500, refund: true });
  expect((await page({ min: 30, max: 30 })).total).toBe(1);
  expect((await page({ min: null, max: 100 })).total).toBe(1);
  expect((await page({ min: 100, max: null })).total).toBe(1);
});

it("a deposit can be turned into a refund and back", async () => {
  const id = await save({ type: "INCOME", categoryId: null });
  const stored = async () => {
    const t = await prisma.transaction.findUniqueOrThrow({ where: { id } });
    return [t.type, Number(t.amount)];
  };
  await updateTransactionAction(id, input({ refund: true }));
  expect(await stored()).toEqual(["EXPENSE", -100]);
  await updateTransactionAction(id, input({ type: "INCOME", categoryId: null }));
  expect(await stored()).toEqual(["INCOME", 100]);
});

it("a refund can't become a recurring item", async () => {
  const id = await save({ refund: true });
  expect(await convertToRecurringAction(id, { frequency: "MONTHLY" })).toMatchObject({
    ok: false, error: expect.stringMatching(/refund/i),
  });
});

it("importing the bank's copy of a refund flags it as already recorded", async () => {
  await save({ amount: 30, refund: true });
  const res = await analyzeImportAction([{ date: "2026-12-10", amount: 30, type: "INCOME", description: "Costco" }] as never);
  expect(JSON.stringify(res)).toContain("Already recorded");
});

it("a refund isn't mistaken for a purchase", async () => {
  const id = await save({ date: "2026-12-20", amount: 30, refund: true });
  const ctx = {
    userId: session.userId, householdId, todayISO: "2026-12-21", now: new Date("2026-12-21T12:00:00Z"),
    event: { kind: "plaid-sync" as const, newTransactionIds: [id] },
  };
  expect(await newMerchant.evaluate({ ...ctx, params: {} })).toEqual([]);
  expect(await noSpendStreak.evaluate({ ...ctx, params: { days: 3 } })).toHaveLength(1);
  expect(await getTopMerchants(householdId, "2026-12-01")).toEqual([]);
});
