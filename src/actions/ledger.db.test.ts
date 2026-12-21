import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { makeHousehold, resetDb } from "@/test/db";

const session = { userId: "" };
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: async () => session, getSession: async () => ({ user: { id: session.userId } }) }));
vi.mock("@/lib/user-tz", async (original) => ({
  ...(await original<typeof import("@/lib/user-tz")>()),
  userTodayISO: async () => "2026-12-21",
}));

import { getUpcoming } from "@/lib/calendar";
import { parseISODay } from "@/lib/dates";
import { getNetWorthHistory } from "@/lib/snapshots";
import { EMPTY_TRANSACTION_FILTERS, getTransactionsPage, UNCATEGORIZED_ID } from "@/lib/queries";
import { bulkSetCategoryAction, materializeOccurrenceAction, updateTransactionAction } from "./transactions";
import { deleteRecurringAction } from "./recurring";
import { archiveAccountAction, updateAccountAction } from "./accounts";
import { assignOfferCardAction, importCardOffersAction } from "./card-offers";
import { applyRulesAction, previewRulesAction, undoRuleRunAction } from "./rule-runs";
import { getBudgetSuggestionsAction } from "./budget-suggestions";
import { deleteCategoryAction } from "./categories";

let householdId: string;
let food: string;
let home: string;
let checking: string;

beforeEach(async () => {
  await resetDb();
  const h = await makeHousehold();
  householdId = h.householdId;
  session.userId = h.userId;
  const cat = (name: string) => prisma.category.create({ data: { householdId, name, kind: "EXPENSE" } });
  food = (await cat("Food")).id;
  home = (await cat("Home")).id;
  checking = (await prisma.financialAccount.create({ data: { householdId, name: "Checking", type: "CHECKING" } })).id;
});

const txn = (data: object = {}) =>
  prisma.transaction.create({
    data: {
      householdId,
      accountId: checking,
      type: "EXPENSE",
      amount: 100,
      date: parseISODay("2026-12-20"),
      description: "Costco",
      ...data,
    },
  });
const splitTxn = (data: object = {}) =>
  txn({ splits: { create: [{ categoryId: food, amount: 60 }, { categoryId: home, amount: 40 }] }, ...data });
const rentRule = () =>
  prisma.recurringRule.create({
    data: {
      householdId,
      description: "Rent",
      versions: {
        create: {
          type: "EXPENSE",
          amount: 900,
          frequency: "MONTHLY",
          startDate: parseISODay("2026-01-24"),
          effectiveFrom: parseISODay("2026-01-24"),
        },
      },
    },
  });
const get = (id: string) => prisma.transaction.findUniqueOrThrow({ where: { id }, include: { splits: true, tags: true } });

describe("split transactions", () => {
  const page = (categoryIds: string[]) =>
    getTransactionsPage(householdId, "2026-12-01", "2026-12-31", { ...EMPTY_TRANSACTION_FILTERS, categoryIds });

  it("are found by either category, counting only that part", async () => {
    await splitTxn();
    const res = await page([food]);
    expect(res.total).toBe(1);
    expect(res.expense).toBe(60);
  });

  it("are not listed as uncategorized", async () => {
    await splitTxn();
    await txn();
    expect((await page([UNCATEGORIZED_ID])).total).toBe(1);
  });

  it("count toward budget suggestions", async () => {
    for (const m of ["07", "08", "09", "10", "11"]) await splitTxn({ date: parseISODay(`2026-${m}-15`) });
    const res = await getBudgetSuggestionsAction({ month: "2026-12-01" });
    if (!res.ok) throw new Error(res.error);
    const row = res.data.categories.find((c) => c.categoryId === food);
    expect(row?.recentTotals.at(-1)).toBe(60);
  });

  it("keep their parts when a rule sets a category", async () => {
    const t = await splitTxn();
    await prisma.rule.create({
      data: {
        householdId,
        conditions: [{ type: "descriptionContains", value: "costco" }],
        actions: [{ type: "setCategory", categoryId: food }],
      },
    });
    expect(await previewRulesAction()).toMatchObject({ wouldCategorize: 0 });
    await applyRulesAction();
    expect((await get(t.id)).categoryId).toBeNull();
  });
});

describe("recurring bills", () => {
  it("drop out of Upcoming once paid a few days early", async () => {
    const rule = await rentRule();
    await txn({ recurringRuleId: rule.id, date: parseISODay("2026-12-20"), description: "Rent", amount: 900 });
    expect(await getUpcoming(householdId, "2026-12-21")).toEqual([]);
  });

  it("can be marked paid again after the first record was trashed", async () => {
    const rule = await rentRule();
    await txn({ recurringRuleId: rule.id, date: parseISODay("2026-12-24"), deletedAt: new Date() });
    await materializeOccurrenceAction(rule.id, "2026-12-24");
    expect(await prisma.transaction.count({ where: { deletedAt: null } })).toBe(1);
  });

  it("send their transactions to the trash when deleted together", async () => {
    const rule = await rentRule();
    const t = await txn({ recurringRuleId: rule.id });
    await deleteRecurringAction(rule.id, true);
    expect((await get(t.id)).deletedAt).not.toBeNull();
  });
});

describe("net worth history", () => {
  const snap = (date: string, balance: number) =>
    prisma.accountSnapshot.create({ data: { accountId: checking, date: parseISODay(date), balance } });

  it("keeps an archived account's past", async () => {
    await snap("2026-12-15", 500);
    await prisma.financialAccount.update({ where: { id: checking }, data: { currentBalance: 500 } });
    await prisma.financialAccount.create({ data: { householdId, name: "Other", type: "SAVINGS" } });
    await prisma.accountSnapshot.create({ data: { accountId: checking, date: parseISODay("2026-12-18"), balance: 500 } });
    await prisma.financialAccount.update({ where: { id: checking }, data: { archived: true } });
    const net = Object.fromEntries((await getNetWorthHistory(householdId, 10, "2026-12-21")).map((p) => [p.date, p.net]));
    expect(net["2026-12-16"]).toBe(500);
    expect(net["2026-12-18"]).toBe(500);
    expect(net["2026-12-19"]).toBe(0);
  });

  it("records a point when a balance is edited by hand, and when archiving", async () => {
    await updateAccountAction(checking, { name: "Checking", type: "CHECKING", currentBalance: 750 });
    expect(Number((await prisma.accountSnapshot.findFirstOrThrow()).balance)).toBe(750);
    await prisma.accountSnapshot.deleteMany();
    await archiveAccountAction(checking);
    expect(await prisma.accountSnapshot.count()).toBe(1);
  });
});

it("keeps a hand-picked card when offers are imported again", async () => {
  const card = await prisma.financialAccount.create({ data: { householdId, name: "Travel", type: "CREDIT_CARD" } });
  const payload = JSON.stringify({
    source: "chase-offers",
    exportedAt: "2026-12-21T00:00:00Z",
    offers: [{ card: "Mystery (...9999)", merchant: "Shop", value: "10% back", expires: null }],
  });
  const first = await importCardOffersAction(payload);
  expect(first).toMatchObject({ ok: true });
  await assignOfferCardAction("Mystery (...9999)", card.id);
  const again = await importCardOffersAction(payload);
  expect((await prisma.cardOffer.findFirstOrThrow()).financialAccountId).toBe(card.id);
  expect(again.ok && again.data?.unmatchedCards).toEqual([]);
});

describe("applying rules", () => {
  const rule = (actions: object[]) =>
    prisma.rule.create({
      data: { householdId, conditions: [{ type: "descriptionContains", value: "costco" }], actions } as never,
    });
  const apply = async () => {
    const res = await applyRulesAction();
    if (!res.ok) throw new Error(res.error);
    return res.runId!;
  };

  it("changes nothing when it can't finish", async () => {
    const [a] = [await txn(), await txn()];
    await rule([{ type: "setCategory", categoryId: food }]);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await prisma.$executeRawUnsafe(`ALTER TABLE "RuleRunChange" ADD CONSTRAINT boom CHECK (false) NOT VALID`);
    try {
      expect((await applyRulesAction()).ok).toBe(false);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "RuleRunChange" DROP CONSTRAINT boom`);
      spy.mockRestore();
    }
    expect((await get(a.id)).categoryId).toBeNull();
  });

  it("fills an empty category but never a chosen one", async () => {
    const [a, b] = [await txn(), await txn({ categoryId: home })];
    await rule([{ type: "setCategory", categoryId: food }]);
    expect(await applyRulesAction()).toMatchObject({ categorized: 1 });
    expect((await get(a.id)).categoryId).toBe(food);
    expect((await get(b.id)).categoryId).toBe(home);
  });

  it("splits and tags, and undo puts both back", async () => {
    const [old, added] = await Promise.all(
      ["old", "added"].map((name) => prisma.tag.create({ data: { householdId, name } })),
    );
    const t = await txn({ categoryId: food, tags: { connect: { id: old.id } } });
    await rule([
      { type: "split", parts: [{ categoryId: food, ratio: 3 }, { categoryId: home, ratio: 1 }] },
      { type: "addTag", tagId: old.id },
      { type: "addTag", tagId: added.id },
    ]);
    const runId = await apply();
    const after = await get(t.id);
    expect(after.categoryId).toBeNull();
    expect(after.splits.map((x) => Number(x.amount)).sort()).toEqual([25, 75]);
    expect(after.tags).toHaveLength(2);

    await undoRuleRunAction(runId);
    const undone = await get(t.id);
    expect(undone).toMatchObject({ categoryId: food, splits: [] });
    expect(undone.tags.map((x) => x.id)).toEqual([old.id]);
  });

  it("runs only the rule it was given, and records nothing when none match", async () => {
    await txn();
    const other = await rule([{ type: "setCategory", categoryId: food }]);
    const mine = await prisma.rule.create({
      data: { householdId, conditions: [{ type: "descriptionContains", value: "zzz" }], actions: [{ type: "markTransfer" }] },
    });
    expect(await applyRulesAction(mine.id)).toMatchObject({ ok: true, runId: undefined });
    expect(await prisma.ruleRun.count()).toBe(0);
    await applyRulesAction(other.id);
    expect((await prisma.ruleRun.findFirstOrThrow()).ruleId).toBe(other.id);
  });

  it("undo leaves edits made since the run alone", async () => {
    const [a, b] = [await txn(), await txn()];
    await rule([{ type: "setCategory", categoryId: food }, { type: "rewriteDescription", to: "Warehouse" }]);
    const runId = await apply();
    await bulkSetCategoryAction([a.id], home);
    await undoRuleRunAction(runId);
    expect(await get(a.id)).toMatchObject({ categoryId: home, description: "Costco" });
    expect(await get(b.id)).toMatchObject({ categoryId: null, description: "Costco" });
  });

  it("undo also releases the other half of a transfer it paired", async () => {
    const card = await prisma.financialAccount.create({ data: { householdId, name: "Card", type: "CREDIT_CARD" } });
    const recent = parseISODay(new Date().toISOString().slice(0, 10));
    const out = await txn({ date: recent });
    const credit = await txn({ type: "INCOME", accountId: card.id, date: recent, description: "Payment" });
    const other = await txn({ amount: 5, date: recent });
    await rule([{ type: "markTransfer" }]);
    await prisma.rule.updateMany({
      data: { conditions: [{ type: "amountRange", min: 5, max: 5 }] },
    });
    const runId = await apply();
    expect((await get(out.id)).isTransfer).toBe(true);
    await undoRuleRunAction(runId);
    for (const id of [out.id, credit.id, other.id]) {
      expect(await get(id)).toMatchObject({ isTransfer: false, transferPeerId: null });
    }
  });
});

it("deleting a category takes it out of the rules that used it", async () => {
  await prisma.rule.create({
    data: {
      householdId,
      conditions: [{ type: "descriptionContains", value: "x" }],
      actions: [{ type: "setCategory", categoryId: food }, { type: "markTransfer" }],
    },
  });
  await deleteCategoryAction(food);
  expect((await prisma.rule.findFirstOrThrow()).actions).toEqual([{ type: "markTransfer" }]);
});

it("remembers which fields of a bank transaction were edited by hand", async () => {
  const t = await txn({ plaidTransactionId: "p1", categoryId: food });
  await updateTransactionAction(t.id, {
    type: "EXPENSE", amount: 100, date: "2026-12-20", description: "Groceries", accountId: checking, categoryId: food,
  });
  expect((await get(t.id)).editedFields).toEqual(["description"]);
  await bulkSetCategoryAction([t.id], null);
  expect((await get(t.id)).editedFields).toEqual(["description", "categoryId"]);
});
