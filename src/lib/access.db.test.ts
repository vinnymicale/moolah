import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { compare, hash } from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { makeHousehold, resetDb } from "@/test/db";

const session = { userId: "" };
const signIn = vi.fn();
const itemPublicTokenExchange = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(to), { digest: `NEXT_REDIRECT;${to}` });
  },
}));
vi.mock("@/auth", () => ({ auth: async () => ({ user: { id: session.userId } }), signIn: (...a: unknown[]) => signIn(...a) }));
vi.mock("@/lib/user-tz", () => ({ userTodayISO: async () => "2026-12-21" }));
vi.mock("@/lib/plaid", () => ({
  getPlaidClient: async () => ({ itemPublicTokenExchange, itemGet: async () => ({ data: { item: {} } }) }),
}));

import { changePasswordAction } from "@/actions/account";
import { createCategoryAction } from "@/actions/categories";
import { createRecurringAction } from "@/actions/recurring";
import { createContributionAction } from "@/actions/retirement";
import { convertToRecurringAction, createTransactionAction } from "@/actions/transactions";
import { POST as confirmChat } from "@/app/api/chat/confirm/route";
import { POST as exchangeToken } from "@/app/api/plaid/exchange-token/route";
import { GET as getAttachment } from "@/app/api/attachments/[id]/route";
import { GET as health } from "@/app/api/health/route";
import { GET as downloadBackup } from "@/app/api/backup/route";
import { GET as exportCsv } from "@/app/(app)/transactions/export/route";
import { GET as exportAttachments } from "@/app/(app)/transactions/attachments/route";
import { runBackupNowAction } from "@/actions/backup";
import { LocalDestination } from "@/lib/backup/local";
import { refreshToken } from "@/lib/session-token";
import type { Capability } from "@/lib/capabilities";

let householdId: string;
let ownerId: string;

beforeEach(async () => {
  await resetDb();
  signIn.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  ({ householdId, userId: ownerId } = await makeHousehold());
  session.userId = ownerId;
});

/** Sign in as a plain member without the given permissions. */
async function asMember(denied: Capability[] = [], user: object = {}) {
  const member = await prisma.user.create({
    data: {
      email: "sam@moolah.local",
      name: "Sam",
      passwordHash: await hash("old-password", 4),
      ...user,
      membership: { create: { householdId, role: "MEMBER", deniedCapabilities: denied } },
    },
  });
  session.userId = member.id;
  return member;
}
const post = (body: unknown) => new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(body) });
const txn = { type: "EXPENSE" as const, amount: 5, date: "2026-12-20", description: "Coffee" };
const monthly = { frequency: "MONTHLY" as const, interval: 1 };

describe("assistant writes", () => {
  it("need the permission for what they change", async () => {
    const category = await prisma.category.create({ data: { householdId, name: "Food", kind: "EXPENSE" } });
    await asMember(["MANAGE_BUDGETS", "MANAGE_RECURRING"]);
    const base = { id: "w1", summary: "s", fields: [] };
    const budget = { ...base, tool: "set_budget", payload: { categoryId: category.id, limit: 5, month: "2026-12" } };
    const recurring = {
      ...base,
      tool: "create_recurring_rule",
      payload: {
        type: "EXPENSE", amount: 5, description: "x", frequency: "MONTHLY", interval: 1,
        startDate: "2026-12-01", dayOfMonth: null, categoryId: null, accountId: null,
      },
    };
    expect((await confirmChat(post({ staged: budget }))).status).toBe(403);
    expect((await confirmChat(post({ staged: recurring }))).status).toBe(403);
    expect(await prisma.budget.count()).toBe(0);
    expect(await prisma.recurringRule.count()).toBe(0);
  });
});

describe("recurring items created from a transaction", () => {
  it("need the recurring permission", async () => {
    await asMember(["MANAGE_RECURRING"]);
    expect((await createTransactionAction({ ...txn, recurring: monthly })).ok).toBe(false);
    const plain = await createTransactionAction(txn);
    expect(plain.ok).toBe(true);
    expect((await convertToRecurringAction(plain.id!, monthly)).ok).toBe(false);
    expect(await prisma.recurringRule.count()).toBe(0);
  });
});

it("receipts need permission to view transactions", async () => {
  const t = await prisma.transaction.create({
    data: { householdId, type: "EXPENSE", amount: 1, date: new Date(), description: "x" },
  });
  const file = await prisma.attachment.create({
    data: { householdId, transactionId: t.id, filename: "r.pdf", mimeType: "application/pdf", size: 1, data: Buffer.from("x") },
  });
  const open = () => getAttachment(new NextRequest("http://localhost/x"), { params: Promise.resolve({ id: file.id }) });
  expect((await open()).status).toBe(200);
  await asMember(["VIEW_TRANSACTIONS"]);
  expect((await open()).status).toBe(403);
});

describe("passwords", () => {
  it("changing one signs out every other session", async () => {
    const user = await asMember();
    const token = await refreshToken({}, { id: user.id });
    expect(await refreshToken(token!)).toMatchObject({ uid: user.id });
    expect(await changePasswordAction({ current: "old-password", next: "new-password" })).toMatchObject({ ok: true });
    expect(await refreshToken(token!)).toBeNull();
    expect(signIn).toHaveBeenCalledWith("local-login", expect.objectContaining({ redirect: false }));
  });

  it("a session ends when its account is removed", async () => {
    const user = await asMember();
    const token = await refreshToken({}, { id: user.id });
    await prisma.user.delete({ where: { id: user.id } });
    expect(await refreshToken(token!)).toBeNull();
  });

  it("a session from before this check existed still works", async () => {
    expect(await refreshToken({ uid: ownerId })).toMatchObject({ uid: ownerId });
  });

  it("must actually change", async () => {
    const user = await asMember([], { mustChangePassword: true });
    expect((await changePasswordAction({ current: "old-password", next: "old-password" })).ok).toBe(false);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.mustChangePassword).toBe(true);
    expect(await compare("old-password", row.passwordHash!)).toBe(true);
  });

  it("can't be guessed at speed through the change form", async () => {
    await asMember();
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push(await changePasswordAction({ current: "wrong-guess", next: "new-password" }));
    expect(tries.at(-1)).toMatchObject({ ok: false, error: expect.stringMatching(/too many/i) });
  });

  it("an account on its temporary password can't use the API or actions", async () => {
    await asMember([], { mustChangePassword: true });
    expect((await confirmChat(post({}))).status).toBe(403);
    await expect(createTransactionAction(txn)).rejects.toThrow("/change-password");
  });
});

describe("ids that belong to another household", () => {
  let theirs: { householdId: string; category: string; account: string; txn: string };
  beforeEach(async () => {
    const other = await makeHousehold("Other");
    const mine = { householdId: other.householdId };
    const account = await prisma.financialAccount.create({ data: { ...mine, name: "A", type: "CHECKING" } });
    theirs = {
      ...mine,
      account: account.id,
      category: (await prisma.category.create({ data: { ...mine, name: "C", kind: "EXPENSE" } })).id,
      txn: (await prisma.transaction.create({
        data: { ...mine, type: "EXPENSE", amount: 1, date: new Date(), description: "x" },
      })).id,
    };
  });
  const bill = { ...monthly, type: "EXPENSE" as const, amount: 5, description: "Bill", startDate: "2026-12-01" };

  it("can't be used in a recurring item", async () => {
    expect((await createRecurringAction({ ...bill, accountId: theirs.account })).ok).toBe(false);
    expect((await createRecurringAction({ ...bill, categoryId: theirs.category })).ok).toBe(false);
    expect((await createRecurringAction(bill)).ok).toBe(true);
  });

  it("can't be a category's parent", async () => {
    expect((await createCategoryAction({ name: "Child", kind: "EXPENSE", parentId: theirs.category })).ok).toBe(false);
  });

  it("can't be tied to a contribution", async () => {
    const ira = await prisma.financialAccount.create({ data: { householdId, name: "IRA", type: "RETIREMENT" } });
    const input = { financialAccountId: ira.id, date: "2026-12-01", amount: 5, source: "EMPLOYEE_ROTH" as const };
    expect(await createContributionAction({ ...input, transactionId: theirs.txn })).toMatchObject({ ok: false });
    expect(await createContributionAction(input)).toMatchObject({ ok: true });
  });

  it("can't take over a bank connection", async () => {
    await prisma.plaidItem.create({ data: { householdId: theirs.householdId, itemId: "item-1", accessToken: "theirs" } });
    itemPublicTokenExchange.mockResolvedValue({ data: { access_token: "mine", item_id: "item-1" } });
    expect((await exchangeToken(post({ public_token: "p" }))).status).toBe(409);
    expect((await prisma.plaidItem.findFirstOrThrow()).accessToken).toBe("theirs");
  });
});

it("never shows a raw Plaid error", async () => {
  itemPublicTokenExchange.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.4:5432"));
  const res = await exchangeToken(post({ public_token: "p" }));
  expect(JSON.stringify(await res.json())).not.toContain("10.0.0.4");
});

it("the public health check doesn't name misconfigured settings", async () => {
  vi.stubEnv("PLAID_CLIENT_ID", "only-half");
  vi.stubEnv("PLAID_SECRET", "");
  try {
    expect(await (await health()).json()).toEqual({ status: "error", db: "up", config: "error" });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("downloading a backup is written to the activity log", async () => {
  expect((await downloadBackup()).status).toBe(200);
  expect(await prisma.auditLog.findMany()).toMatchObject([{ action: "backup.download", actorId: ownerId }]);
});

describe("exporting", () => {
  const request = (path: string) => new NextRequest(`http://localhost${path}`);

  it("needs the export permission wherever it starts", async () => {
    await asMember(["EXPORT_DATA"]);
    await expect(exportCsv(request("/transactions/export"))).rejects.toThrow(/^\//);
    await expect(exportAttachments(request("/transactions/attachments"))).rejects.toThrow(/^\//);
  });
});

it("a backup failure doesn't repeat the server's own error text", async () => {
  await prisma.backupConfig.create({ data: { householdId, destination: "local" } });
  vi.spyOn(LocalDestination.prototype, "put").mockRejectedValue(new Error("EACCES: /srv/secret/path"));
  const res = await runBackupNowAction();
  expect(res.ok).toBe(false);
  expect(JSON.stringify(res)).not.toContain("/srv/secret/path");
  const { lastError } = await prisma.backupConfig.findUniqueOrThrow({ where: { householdId } });
  expect(lastError).not.toContain("/srv/secret/path");
});
