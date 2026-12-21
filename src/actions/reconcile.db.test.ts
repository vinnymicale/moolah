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

import { getReconciliation } from "@/lib/queries/reconcile";
import { finishReconciliationAction, undoReconciliationAction } from "./reconcile";

let householdId: string;
let checking: string;
let card: string;

beforeEach(async () => {
  await resetDb();
  const h = await makeHousehold();
  householdId = h.householdId;
  session.userId = h.userId;
  const account = (data: object) =>
    prisma.financialAccount.create({ data: { householdId, name: "A", type: "CHECKING", ...data } });
  checking = (await account({})).id;
  card = (await account({ type: "CREDIT_CARD", isAsset: false })).id;
});

const txn = async (type: "INCOME" | "EXPENSE", amount: number, date: string, accountId = checking) =>
  (await prisma.transaction.create({
    data: { householdId, accountId, type, amount, date: parseISODay(date), description: "x" },
  })).id;
const finish = (over: object) =>
  finishReconciliationAction({
    accountId: checking, startDate: "2026-11-01", statementDate: "2026-11-30",
    openingBalance: 1000, closingBalance: 1000, transactionIds: [], ...over,
  });

describe("reconciling an account", () => {
  it("finishes when the checked transactions explain the balance", async () => {
    const ids = [await txn("INCOME", 500, "2026-11-05"), await txn("EXPENSE", 120.1, "2026-11-08")];
    expect(await finish({ closingBalance: 1379.9, transactionIds: ids })).toMatchObject({ ok: true });
    const view = await getReconciliation(householdId, checking);
    expect(view!.open).toEqual([]);
    expect(view!.history).toMatchObject([{ closingBalance: 1379.9, count: 2, offBy: 0 }]);
  });

  it("refuses while it is off, and says by how much", async () => {
    const id = await txn("EXPENSE", 20, "2026-11-08");
    expect(await finish({ closingBalance: 975, transactionIds: [id] })).toEqual({
      ok: false, error: expect.stringContaining("$5.00"),
    });
    expect(await prisma.reconciliation.count()).toBe(0);
  });

  it("counts what is owed on a credit card", async () => {
    const ids = [
      await txn("EXPENSE", 80, "2026-11-08", card),
      await txn("INCOME", 50, "2026-11-09", card),
      await txn("EXPENSE", -10, "2026-11-10", card),
    ];
    expect(
      await finish({ accountId: card, openingBalance: 200, closingBalance: 220, transactionIds: ids }),
    ).toMatchObject({ ok: true });
  });

  it("opens the next statement where the last one closed", async () => {
    await finish({ closingBalance: 1000 });
    const id = await txn("EXPENSE", 40, "2026-12-05");
    // Whatever opening balance the browser sends is ignored now.
    expect(
      await finish({ statementDate: "2026-12-15", openingBalance: 9, closingBalance: 960, transactionIds: [id] }),
    ).toMatchObject({ ok: true });
  });

  it("points out a finished statement that no longer adds up", async () => {
    const id = await txn("EXPENSE", 20, "2026-11-08");
    await finish({ closingBalance: 980, transactionIds: [id] });
    await prisma.transaction.update({ where: { id }, data: { amount: 25 } });
    expect((await getReconciliation(householdId, checking))!.history[0].offBy).toBe(5);
  });

  it("only takes this account's open transactions from the statement period", async () => {
    const otherAccount = await txn("EXPENSE", 0.01, "2026-11-08", card);
    const later = await txn("EXPENSE", 0.01, "2026-12-08");
    for (const id of [otherAccount, later, "missing"]) {
      expect(await finish({ closingBalance: 999.99, transactionIds: [id] })).toMatchObject({ ok: false });
    }
  });

  it("undoes the latest statement only", async () => {
    const id = await txn("EXPENSE", 20, "2026-11-08");
    await finish({ closingBalance: 980, transactionIds: [id] });
    await finish({ statementDate: "2026-12-15", closingBalance: 980 });
    const [latest, first] = (await getReconciliation(householdId, checking))!.history;
    expect(await undoReconciliationAction(first.id)).toMatchObject({ ok: false });
    expect(await undoReconciliationAction(latest.id)).toMatchObject({ ok: true });
    expect(await undoReconciliationAction(first.id)).toMatchObject({ ok: true });
    expect((await getReconciliation(householdId, checking))!.open.map((t) => t.id)).toEqual([id]);
  });

  it("can't reach another household's account", async () => {
    const other = await makeHousehold("Other");
    expect(await getReconciliation(other.householdId, checking)).toBeNull();
    session.userId = other.userId;
    expect(await finish({})).toMatchObject({ ok: false });
  });
});
