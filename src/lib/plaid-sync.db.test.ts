import { beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError } from "axios";
import { prisma } from "./prisma";
import { syncPlaidItem } from "./plaid-sync";
import { syncItems, findDueItems } from "./plaid-sweep";
import { makeHousehold, resetDb } from "@/test/db";
import { runRules } from "./notifications/engine";

const plaid = {
  transactionsSync: vi.fn(),
  accountsBalanceGet: vi.fn(),
  accountsGet: vi.fn(),
  liabilitiesGet: vi.fn(),
};
vi.mock("./plaid", () => ({ getPlaidClient: async () => plaid }));

const charge = (over: object = {}) => ({
  transaction_id: "t1",
  account_id: "pa1",
  amount: 12,
  date: "2026-12-10",
  name: "SHELL OIL",
  merchant_name: "Shell",
  pending: true,
  pending_transaction_id: null,
  personal_finance_category: { primary: "TRANSPORTATION", detailed: "TRANSPORTATION_FUEL" },
  counterparties: [],
  ...over,
});
const page = (over: object) => ({
  data: { added: [], modified: [], removed: [], has_more: false, next_cursor: "c", ...over },
});
const plaidError = (code: string) =>
  Object.assign(new AxiosError("Request failed with status code 400"), {
    response: { data: { error_code: code, error_message: "the login details of this item have changed" } },
  });

let ids: { userId: string; householdId: string; itemId: string; gas: string; mine: string };

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  plaid.accountsBalanceGet.mockResolvedValue({ data: { accounts: [] } });
  plaid.accountsGet.mockResolvedValue({ data: { accounts: [] } });
  plaid.liabilitiesGet.mockRejectedValue(new Error("not enabled"));
  const { userId, householdId } = await makeHousehold();
  const [gas, mine] = await Promise.all(
    ["Gas / Fuel", "Mine"].map((name) => prisma.category.create({ data: { householdId, name, kind: "EXPENSE" } })),
  );
  const account = await prisma.financialAccount.create({ data: { householdId, name: "Checking", type: "CHECKING" } });
  const item = await prisma.plaidItem.create({
    data: {
      householdId,
      itemId: "item",
      accessToken: "token",
      institutionName: "Sample Bank",
      linkedAccounts: {
        create: { plaidAccountId: "pa1", name: "Checking", plaidType: "depository", financialAccountId: account.id },
      },
    },
  });
  ids = { userId, householdId, itemId: item.id, gas: gas.id, mine: mine.id };
});

const sync = (over: object) => {
  plaid.transactionsSync.mockResolvedValueOnce(page(over));
  return syncPlaidItem(ids.itemId, ids.householdId);
};
const only = async () => {
  const rows = await prisma.transaction.findMany({ include: { tags: true, splits: true } });
  expect(rows).toHaveLength(1);
  return rows[0];
};

describe("changes the user made", () => {
  it("survive the bank updating the charge", async () => {
    await sync({ added: [charge()] });
    await prisma.transaction.updateMany({
      data: { categoryId: ids.mine, isTransfer: true, description: "Road trip", editedFields: ["description"] },
    });
    await sync({ modified: [charge({ amount: 13 })] });
    const row = await only();
    expect(row).toMatchObject({ categoryId: ids.mine, isTransfer: true, description: "Road trip" });
    expect(Number(row.amount)).toBe(13);
  });

  it("stay cleared when the user removed the category", async () => {
    await sync({ added: [charge()] });
    await prisma.transaction.updateMany({ data: { categoryId: null, editedFields: ["categoryId"] } });
    await sync({ modified: [charge()] });
    expect((await only()).categoryId).toBeNull();
  });

  it("carry over when a pending charge posts under a new id", async () => {
    await sync({ added: [charge()] });
    const before = await only();
    await prisma.transaction.update({
      where: { id: before.id },
      data: { categoryId: ids.mine, note: "with Sam", tags: { create: { householdId: ids.householdId, name: "trip" } } },
    });
    await sync({
      added: [charge({ transaction_id: "t2", pending: false, pending_transaction_id: "t1", amount: 14 })],
      removed: [{ transaction_id: "t1" }],
    });
    const row = await only();
    expect(row).toMatchObject({ id: before.id, categoryId: ids.mine, note: "with Sam", cleared: true, plaidTransactionId: "t2" });
    expect(row.tags.map((t) => t.name)).toEqual(["trip"]);
  });

  it("carry over when the pending copy is removed on an earlier page", async () => {
    await sync({ added: [charge()] });
    await prisma.transaction.updateMany({ data: { note: "keep" } });
    plaid.transactionsSync.mockResolvedValueOnce(page({ removed: [{ transaction_id: "t1" }], has_more: true }));
    await sync({ added: [charge({ transaction_id: "t2", pending: false, pending_transaction_id: "t1" })] });
    expect((await only()).note).toBe("keep");
  });

  it("keep a trashed pending charge in the trash once it posts", async () => {
    await sync({ added: [charge()] });
    await prisma.transaction.updateMany({ data: { deletedAt: new Date() } });
    await sync({ added: [charge({ transaction_id: "t2", pending: false, pending_transaction_id: "t1" })] });
    expect((await only()).deletedAt).not.toBeNull();
  });

  it("keep splits adding up when the final amount differs", async () => {
    await sync({ added: [charge({ amount: 100 })] });
    const { id } = await only();
    await prisma.transaction.update({
      where: { id },
      data: {
        categoryId: null,
        splits: { create: [{ categoryId: ids.mine, amount: 75 }, { categoryId: ids.gas, amount: 25 }] },
      },
    });
    await sync({ modified: [charge({ amount: 120 })] });
    const row = await only();
    expect(row.categoryId).toBeNull();
    expect(row.splits.map((s) => Number(s.amount)).sort((a, b) => b - a)).toEqual([90, 30]);
  });
});

it("ignores a rule whose category was deleted instead of failing the sync", async () => {
  await prisma.rule.create({
    data: {
      householdId: ids.householdId,
      conditions: [{ type: "descriptionContains", value: "shell" }],
      actions: [{ type: "setCategory", categoryId: "gone" }],
    },
  });
  await sync({ added: [charge()] });
  expect((await only()).categoryId).toBe(ids.gas);
});

it("adds a rule's live tags to new and updated charges, skipping deleted ones", async () => {
  await sync({ added: [charge()] });
  const tag = await prisma.tag.create({ data: { householdId: ids.householdId, name: "fuel" } });
  await prisma.rule.create({
    data: {
      householdId: ids.householdId,
      conditions: [{ type: "descriptionContains", value: "shell" }],
      actions: [{ type: "addTag", tagId: tag.id }, { type: "addTag", tagId: "gone" }],
    },
  });
  await sync({ modified: [charge()], added: [charge({ transaction_id: "t9" })] });
  const rows = await prisma.transaction.findMany({ include: { tags: true } });
  expect(rows.map((r) => r.tags.map((t) => t.name))).toEqual([["fuel"], ["fuel"]]);
});

it("deletes charges the bank removed", async () => {
  await sync({ added: [charge()] });
  await sync({ removed: [{ transaction_id: "t1" }] });
  expect(await prisma.transaction.count()).toBe(0);
});

describe("a full re-import", () => {
  const reimport = (over: object) => {
    plaid.transactionsSync.mockResolvedValueOnce(page(over));
    return syncPlaidItem(ids.itemId, ids.householdId, { recategorizeOnly: true });
  };

  it("adopts a charge that came back under a new id", async () => {
    await sync({ added: [charge()] });
    const { id } = await only();
    await reimport({ added: [charge({ transaction_id: "reissued" })] });
    expect(await only()).toMatchObject({ id, plaidTransactionId: "reissued" });
  });

  it("fills an empty category but keeps one the user chose", async () => {
    await sync({ added: [charge(), charge({ transaction_id: "t2", amount: 20 })] });
    await prisma.transaction.update({ where: { plaidTransactionId: "t1" }, data: { categoryId: null } });
    await prisma.transaction.update({ where: { plaidTransactionId: "t2" }, data: { categoryId: ids.mine } });
    await reimport({ added: [charge(), charge({ transaction_id: "t2", amount: 20 })] });
    const byId = new Map((await prisma.transaction.findMany()).map((t) => [t.plaidTransactionId, t.categoryId]));
    expect(byId.get("t1")).toBe(ids.gas);
    expect(byId.get("t2")).toBe(ids.mine);
  });
});

describe("a failing connection", () => {
  const failOnce = async (code: string) => {
    plaid.transactionsSync.mockRejectedValueOnce(plaidError(code));
    await syncItems([{ id: ids.itemId, householdId: ids.householdId }]);
    return prisma.plaidItem.findUniqueOrThrow({ where: { id: ids.itemId } });
  };
  const rule = (trigger: string, params = {}, userId = ids.userId) =>
    prisma.notificationRule.create({ data: { userId, name: trigger, trigger, params: JSON.stringify(params) } });

  it("does not count as a successful sync", async () => {
    const synced = new Date("2026-12-01T00:00:00Z");
    await prisma.plaidItem.update({ where: { id: ids.itemId }, data: { lastSyncedAt: synced } });
    const item = await failOnce("INTERNAL_SERVER_ERROR");
    expect(item.lastSyncedAt).toEqual(synced);
    expect(item.failureCount).toBe(1);
  });

  it("waits before trying again", async () => {
    await failOnce("INTERNAL_SERVER_ERROR");
    expect(await findDueItems({ householdId: ids.householdId })).toEqual([]);
  });

  it("raises the re-login alert", async () => {
    await rule("plaid-reauth");
    await failOnce("ITEM_LOGIN_REQUIRED");
    expect(await prisma.notification.count()).toBe(1);
  });

  it("raises the sync-failing alert from a background sync", async () => {
    await rule("sync-failing", { failures: 2 });
    await failOnce("INTERNAL_SERVER_ERROR");
    expect(await prisma.notification.count()).toBe(0);
    await failOnce("INTERNAL_SERVER_ERROR");
    expect(await prisma.notification.count()).toBe(1);
  });
});

describe("alerts for new transactions", () => {
  const addMember = async (denied: string[] = []) => {
    const member = await prisma.user.create({ data: { name: "Sam", email: "sam@test.local" } });
    await prisma.householdMember.create({
      data: { householdId: ids.householdId, userId: member.id, role: "MEMBER", deniedCapabilities: denied },
    });
    await prisma.notificationRule.create({
      data: { userId: member.id, name: "big", trigger: "large-transaction", params: JSON.stringify({ amount: 100 }) },
    });
    return member;
  };

  it("reach members other than the owner", async () => {
    const member = await addMember();
    await sync({ added: [charge({ amount: 500 })] });
    expect(await prisma.notification.count({ where: { userId: member.id } })).toBe(1);
  });

  it("skip a member who may not view transactions", async () => {
    const member = await addMember(["VIEW_TRANSACTIONS"]);
    await sync({ added: [charge({ amount: 500 })] });
    expect(await prisma.notification.count({ where: { userId: member.id } })).toBe(0);
    const rule = await prisma.notificationRule.findFirstOrThrow();
    await runRules(member.id, ids.householdId, { mode: "sweep", ruleId: rule.id, test: true });
    expect(await prisma.notification.count({ where: { userId: member.id } })).toBe(0);
  });

  it("do not repeat when a pending charge posts", async () => {
    await prisma.notificationRule.create({
      data: { userId: ids.userId, name: "big", trigger: "large-transaction", params: JSON.stringify({ amount: 100 }) },
    });
    await sync({ added: [charge({ amount: 500 })] });
    await sync({ added: [charge({ transaction_id: "t2", amount: 500, pending: false, pending_transaction_id: "t1" })] });
    expect(await prisma.notification.count()).toBe(1);
  });
});

describe("refunds and merged categories", () => {
  it("keeps a deposit the user marked as a refund when the bank updates it", async () => {
    await sync({ added: [charge({ amount: -12 })] });
    await prisma.transaction.updateMany({ data: { type: "EXPENSE", amount: -12, categoryId: ids.gas } });
    await sync({ modified: [charge({ amount: -15, pending: false })] });
    const row = await only();
    expect([row.type, Number(row.amount), row.cleared]).toEqual(["EXPENSE", -15, true]);
  });

  it("files new charges under the category theirs was merged into", async () => {
    await prisma.category.delete({ where: { id: ids.gas } });
    await prisma.category.update({ where: { id: ids.mine }, data: { aliases: ["Gas / Fuel"] } });
    await sync({ added: [charge()] });
    expect((await only()).categoryId).toBe(ids.mine);
  });
});
