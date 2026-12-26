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
import { createContributionAction, createScheduleAction } from "@/actions/retirement";
import {
  deleteItemAction,
  deletePersonAction,
  finishSetupAction,
  saveAccountSettingsAction,
  saveItemAction,
  savePersonAction,
} from "@/actions/retirement-people";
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
import { getRetirementPlanView } from "@/lib/queries/retirement-plan";
import type { SetupInput } from "@/lib/retirement-plan/inputs";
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

describe("the shared retirement plan", () => {
  const person = {
    name: "Alex",
    userId: null,
    birthYear: 1990,
    retireAge: 65,
    salary: 100_000,
    salaryGrowthRate: 0,
    ssMonthlyAtFra: 2_000,
    ssStopWorkAge: null,
    ssStopWorkMonthly: null,
    claimAge: 67,
    healthcarePre65: 18_000,
    healthcareFrom65: 7_500,
    hsaFamily: false,
  };

  it("can't be changed by a viewer or by a member denied it", async () => {
    await asMember(["MANAGE_RETIREMENT"]);
    expect((await savePersonAction(null, person)).ok).toBe(false);

    const viewer = await prisma.user.create({
      data: { email: "vi@moolah.local", name: "Vi", membership: { create: { householdId, role: "VIEWER" } } },
    });
    session.userId = viewer.id;
    expect((await savePersonAction(null, person)).ok).toBe(false);
    expect(await prisma.retirementPerson.count()).toBe(0);
  });

  it("lets a plain member save the owner's person", async () => {
    const created = await savePersonAction(null, { ...person, userId: ownerId });
    expect(created.ok).toBe(true);
    const { id } = (created as { data: { id: string } }).data;

    await asMember();
    expect(await savePersonAction(id, { ...person, userId: ownerId, retireAge: 60 })).toMatchObject({ ok: true });
    expect(await prisma.retirementPerson.findUnique({ where: { id } })).toMatchObject({ householdId, retireAge: 60 });
  });

  it("needs an owner for a percent-of-salary schedule once there are people", async () => {
    const { id: financialAccountId } = await prisma.financialAccount.create({
      data: { householdId, name: "Work plan", type: "RETIREMENT" },
    });
    const save = () =>
      createScheduleAction({
        ...monthly,
        financialAccountId,
        basis: "PERCENT_OF_SALARY",
        percentOfSalary: 6,
        source: "EMPLOYEE_PRETAX",
        startDate: "2026-01-01",
      });
    expect((await save()).ok).toBe(true);

    const created = await savePersonAction(null, person);
    expect(await save()).toEqual({ ok: false, error: "Choose who owns this account first." });

    const personId = (created as { data: { id: string } }).data.id;
    await saveAccountSettingsAction(financialAccountId, {
      personId,
      included: true,
      kind: "K401",
      isRoth: false,
      governmental: true,
      rothContributions: 0,
    });
    expect((await save()).ok).toBe(true);
  });

  it("can't reach another household's people, accounts or items", async () => {
    const mine = await prisma.retirementPerson.create({ data: { householdId, name: "Alex", birthYear: 1990 } });
    await prisma.retirementPerson.create({ data: { householdId, name: "Kim", birthYear: 1991 } });
    const account = await prisma.financialAccount.create({
      data: { householdId, name: "Work plan", type: "RETIREMENT" },
    });
    const item = {
      name: "Pension",
      personId: mine.id,
      kind: "income" as const,
      annualAmount: 20_000,
      start: { type: "retirement" as const },
      end: { type: "years" as const, count: 10 },
      inflationLinked: true,
      affectsSavings: false,
    };
    const settings = {
      personId: mine.id,
      included: true,
      kind: "K401" as const,
      isRoth: false,
      governmental: true,
      rothContributions: 0,
    };
    const savedItem = await saveItemAction(null, item);
    expect(savedItem.ok).toBe(true);
    const itemId = (savedItem as { data: { id: string } }).data.id;
    expect((await saveAccountSettingsAction(account.id, settings)).ok).toBe(true);

    const other = await makeHousehold("Other");
    session.userId = other.userId;
    const theirs = await prisma.financialAccount.create({
      data: { householdId: other.householdId, name: "Theirs", type: "RETIREMENT" },
    });
    const attempts = [
      await savePersonAction(mine.id, person),
      await savePersonAction(null, { ...person, userId: ownerId }),
      await deletePersonAction(mine.id),
      await saveAccountSettingsAction(account.id, { ...settings, personId: null, kind: "BROKERAGE" }),
      await saveAccountSettingsAction(theirs.id, settings),
      await saveItemAction(itemId, { ...item, personId: null, start: { type: "year", year: 2030 } }),
      await saveItemAction(null, item),
      await deleteItemAction(itemId),
    ];
    expect(attempts.map((r) => (r.ok ? "saved" : r.error))).toEqual([
      "Person not found",
      "Login not found",
      "Person not found",
      "Account not found",
      "Person not found",
      "Item not found",
      "Person not found",
      "Item not found",
    ]);
    expect(await prisma.retirementItem.findMany()).toMatchObject([{ id: itemId, start: item.start, end: item.end }]);
    expect(await prisma.retirementAccountSettings.findMany()).toMatchObject([{ personId: mine.id, kind: "K401" }]);
  });
});

describe("setting up the retirement plan", () => {
  const alex = {
    name: "Alex",
    userId: null as string | null,
    birthYear: 1990,
    retireAge: 65,
    salary: "100,000",
    salaryGrowthRate: 0,
    ssMonthlyAtFra: 2_000,
    ssStopWorkAge: null,
    ssStopWorkMonthly: null,
    claimAge: 67,
    healthcarePre65: 18_000,
    healthcareFrom65: 7_500,
    hsaFamily: false,
  };
  let work: string;
  let brokerage: string;
  let input: SetupInput;

  beforeEach(async () => {
    const add = async (name: string, type: "RETIREMENT" | "INVESTMENT") =>
      (await prisma.financialAccount.create({ data: { householdId, name, type, currentBalance: 50_000 } })).id;
    work = await add("Work plan", "RETIREMENT");
    brokerage = await add("Brokerage", "INVESTMENT");
    const details = { included: true, isRoth: false, governmental: true, rothContributions: 0 };
    input = {
      people: [{ ...alex, userId: ownerId }, { ...alex, name: "Kim", birthYear: 1992 }],
      accounts: [
        { ...details, financialAccountId: work, owner: 1, kind: "K401" },
        { ...details, financialAccountId: brokerage, owner: null, kind: "BROKERAGE" },
      ],
      schedules: [
        {
          ...monthly,
          financialAccountId: work,
          basis: "PERCENT_OF_SALARY",
          percentOfSalary: 6,
          source: "EMPLOYEE_PRETAX",
          startDate: "2026-12-21",
        },
      ],
      matches: [{ financialAccountId: work, tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }], annualCap: null }],
      settings: {
        annualSpending: "60,000",
        survivorSpendingPercent: 75,
        taxAllowancePercent: 10,
        healthcareGrowth: 1.5,
        ssCutPercent: 0,
        ssCutStartYear: 2033,
        volatility: 12,
        planToAge: 95,
        expectedReturn: 7,
        inflationRate: 3,
        filingStatus: "MARRIED_JOINT",
        partnerCoverage: true,
      },
    };
  });

  const view = () =>
    getRetirementPlanView({
      householdId,
      todayISO: "2026-12-21",
      viewerId: ownerId,
      canManage: true,
      canViewAccounts: true,
      canViewTransactions: true,
    });

  async function expectNothingSaved() {
    const counts = await Promise.all([
      prisma.retirementPerson.count(),
      prisma.retirementAccountSettings.count(),
      prisma.contributionSchedule.count(),
      prisma.employerMatch.count(),
      prisma.retirementPlan.count(),
    ]);
    expect(counts).toEqual([0, 0, 0, 0, 0]);
  }

  it("saves everything, and the wizard never comes back", async () => {
    expect((await view()).status).toBe("setup");
    expect(await finishSetupAction(input)).toMatchObject({ ok: true });

    const [first, second] = await prisma.retirementPerson.findMany({ orderBy: { sortOrder: "asc" } });
    expect(first).toMatchObject({ name: "Alex", userId: ownerId });
    expect(second).toMatchObject({ name: "Kim", userId: null });
    const saved = await prisma.retirementAccountSettings.findMany();
    expect(new Map(saved.map((a) => [a.financialAccountId, a.personId]))).toEqual(
      new Map([[work, second.id], [brokerage, null]]),
    );
    expect(await prisma.contributionSchedule.findMany()).toMatchObject([{ householdId, financialAccountId: work }]);
    expect(await prisma.employerMatch.findMany()).toMatchObject([{ householdId, financialAccountId: work }]);
    const plan = await prisma.retirementPlan.findUniqueOrThrow({ where: { householdId } });
    expect(Number(plan.annualSpending)).toBe(60_000);
    for (const date of [plan.completedAt, plan.convertedAt, plan.reviewedAt]) expect(date).toBeInstanceOf(Date);

    expect(await view()).toMatchObject({ status: "ready", needsReview: false, people: [{ isViewer: true }, {}] });
  });

  it("saves nothing when one schedule is invalid", async () => {
    const other = await makeHousehold("Other");
    const theirs = await prisma.financialAccount.create({
      data: { householdId: other.householdId, name: "Theirs", type: "RETIREMENT" },
    });
    const [schedule] = input.schedules;
    const withSchedule = (over: object) =>
      finishSetupAction({ ...input, schedules: [schedule, { ...schedule, ...over }] });

    expect(await withSchedule({ financialAccountId: theirs.id })).toEqual({ ok: false, error: "Account not found" });
    expect((await withSchedule({ percentOfSalary: "" })).ok).toBe(false);
    expect((await withSchedule({ financialAccountId: brokerage })).ok).toBe(false);
    await expectNothingSaved();
  });

  it("saves nothing when a write fails partway", async () => {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "ContributionSchedule" ADD CONSTRAINT "test_reject" CHECK (false) NOT VALID`,
    );
    try {
      expect((await finishSetupAction(input)).ok).toBe(false);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "ContributionSchedule" DROP CONSTRAINT "test_reject"`);
    }
    await expectNothingSaved();
  });

  it("creates people once, even when sent twice at the same time", async () => {
    const already = { ok: false, error: "This plan is already set up." };
    const results = await Promise.all([finishSetupAction(input), finishSetupAction(input)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results).toContainEqual(already);
    expect(await finishSetupAction(input)).toEqual(already);
    expect(await prisma.retirementPerson.count()).toBe(2);
    expect(await prisma.contributionSchedule.count()).toBe(1);
  });

  it("works for a completed plan that has no birth year to convert", async () => {
    await prisma.retirementPlan.create({ data: { householdId, completedAt: new Date("2026-01-01") } });
    expect((await view()).status).toBe("setup");
    expect(await finishSetupAction(input)).toMatchObject({ ok: true });
    expect((await view()).status).toBe("ready");
  });

  it("needs an owner for a percent-of-salary contribution saved earlier", async () => {
    await prisma.contributionSchedule.create({
      data: {
        ...monthly,
        householdId,
        financialAccountId: brokerage,
        basis: "PERCENT_OF_SALARY",
        percentOfSalary: 5,
        source: "AFTER_TAX",
        startDate: new Date("2026-01-01"),
      },
    });
    expect(await finishSetupAction(input)).toEqual({
      ok: false,
      error: "Brokerage has a percent-of-salary contribution, so it needs one owner.",
    });
  });
});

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
