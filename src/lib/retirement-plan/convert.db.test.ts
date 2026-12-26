import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { makeHousehold, resetDb } from "@/test/db";
import { addUTCMonths, parseISODay } from "@/lib/dates";
import { loadSpendingTxns } from "@/lib/queries/retirement-spending";
import { ensurePeople } from "./convert";

const TODAY = "2026-12-25";

let householdId: string;
let userId: string;
let k401: string;
let brokerage: string;

beforeEach(async () => {
  await resetDb();
  ({ householdId, userId } = await makeHousehold());
  k401 = await account("401(k)", "RETIREMENT");
  brokerage = await account("Brokerage", "INVESTMENT");
  await prisma.retirementPlan.create({
    data: {
      householdId,
      birthYear: 1990,
      targetRetirementAge: 65,
      currentAnnualSalary: 100000,
      salaryGrowthRate: 1.5,
      incomeReplacementRatio: 80,
      expectedSocialSecurityMonthly: 2000,
      completedAt: new Date(),
    },
  });
});

/** Makes every insert into the table fail while `during` runs. */
async function withFailingInserts(table: "RetirementAccountSettings" | "AuditLog", during: () => Promise<void>) {
  await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD CONSTRAINT "test_reject" CHECK (false) NOT VALID`);
  try {
    await during();
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" DROP CONSTRAINT "test_reject"`);
  }
}

async function account(name: string, type: "RETIREMENT" | "INVESTMENT" | "CHECKING" | "CREDIT_CARD") {
  return (await prisma.financialAccount.create({ data: { householdId, name, type } })).id;
}

async function category(name: string) {
  return (await prisma.category.create({ data: { householdId, name, kind: "EXPENSE" } })).id;
}

/** One expense on the 10th of each of the last 12 complete months. */
async function monthly(name: string, amount: number, accountId: string | null = null) {
  const categoryId = await category(name);
  await prisma.transaction.createMany({
    data: Array.from({ length: 12 }, (_, i) => ({
      householdId, categoryId, accountId, amount, type: "EXPENSE" as const, description: name,
      date: addUTCMonths(parseISODay("2026-11-10"), -i),
    })),
  });
}

const expense = (over: object = {}) =>
  prisma.transaction.create({
    data: {
      householdId, type: "EXPENSE", amount: 50, description: "Shop", date: parseISODay("2026-11-10"), ...over,
    },
  });

const people = () => prisma.retirementPerson.findMany({ where: { householdId } });
const plan = () => prisma.retirementPlan.findUniqueOrThrow({ where: { householdId } });

it("turns the old plan into one person who owns the invested accounts", async () => {
  const checking = await account("Checking", "CHECKING");
  await ensurePeople(householdId, TODAY);

  const [person, ...others] = await people();
  expect(others).toEqual([]);
  expect(person).toMatchObject({ name: "Owner", userId, birthYear: 1990, retireAge: 65, claimAge: 67, ssStopWorkAge: null });
  expect(Number(person.salary)).toBe(100000);
  expect(Number(person.salaryGrowthRate)).toBe(1.5);
  expect(Number(person.ssMonthlyAtFra)).toBe(2000);
  expect(Number(person.healthcarePre65)).toBe(18000);
  expect(Number(person.healthcareFrom65)).toBe(7500);

  const settings = await prisma.retirementAccountSettings.findMany({ where: { householdId } });
  const byAccount = new Map(settings.map((s) => [s.financialAccountId, s]));
  expect(byAccount.get(k401)).toMatchObject({ personId: person.id, kind: "K401", included: true });
  expect(byAccount.get(brokerage)).toMatchObject({ personId: person.id, kind: "BROKERAGE", included: true });
  expect(byAccount.has(checking)).toBe(false);
});

it("keeps the old plan's own columns", async () => {
  const before = await plan();
  await ensurePeople(householdId, TODAY);
  const after = await plan();
  expect({ ...after, annualSpending: null, convertedAt: null, updatedAt: null }).toEqual({ ...before, updatedAt: null });
  expect(after.convertedAt).not.toBeNull();
});

it("takes spending from salary when there is no transaction history", async () => {
  await ensurePeople(householdId, TODAY);
  expect(Number((await plan()).annualSpending)).toBe(80000);
  expect((await plan()).reviewedAt).toBeNull();
});

it("takes spending from a year of transactions", async () => {
  await monthly("Groceries", 4000);
  await ensurePeople(householdId, TODAY);
  expect(Number((await plan()).annualSpending)).toBe(48000);
  expect((await plan()).reviewedAt).toBeNull();
});

it("counts loan payments, which nothing has added as dated costs yet", async () => {
  await monthly("Groceries", 4000);
  await monthly("Student loan", 1000);
  await ensurePeople(householdId, TODAY);
  expect(Number((await plan()).annualSpending)).toBe(60000);
  expect((await plan()).reviewedAt).toBeNull();
});

it("doesn't count old card payments on top of the card's own charges", async () => {
  const [checking, card] = [await account("Checking", "CHECKING"), await account("Card", "CREDIT_CARD")];
  await monthly("Groceries", 4000, card);
  await monthly("Debt Payment", 4000, checking);
  await prisma.transaction.createMany({
    data: Array.from({ length: 12 }, (_, i) => ({
      householdId, accountId: card, type: "INCOME" as const, amount: 4000, description: "Payment thank you",
      date: addUTCMonths(parseISODay("2026-11-12"), -i),
    })),
  });
  const before = await prisma.transaction.findMany({ orderBy: { id: "asc" } });
  await ensurePeople(householdId, TODAY);
  expect(Number((await plan()).annualSpending)).toBe(48000);
  expect(await prisma.transaction.findMany({ orderBy: { id: "asc" } })).toEqual(before);
});

it("counts a card payment when the card itself isn't tracked", async () => {
  const checking = await account("Checking", "CHECKING");
  await monthly("Groceries", 1000, checking);
  await monthly("Debt Payment", 4000, checking);
  await ensurePeople(householdId, TODAY);
  expect(Number((await plan()).annualSpending)).toBe(60000);
});

it("ignores a charge that was refunded after the counted months", async () => {
  await monthly("Groceries", 4000);
  const categoryId = await category("Furniture");
  await expense({ categoryId, amount: 900 });
  await expense({ categoryId, amount: -900, date: parseISODay("2026-12-05") });
  await ensurePeople(householdId, TODAY);
  expect(Number((await plan()).annualSpending)).toBe(48000);
});

it("falls back to salary when nothing in the history counts as spending", async () => {
  await monthly("Taxes", 2000);
  await ensurePeople(householdId, TODAY);
  expect(Number((await plan()).annualSpending)).toBe(80000);
});

it("converts once when two people open the page together", async () => {
  await Promise.all([ensurePeople(householdId, TODAY), ensurePeople(householdId, TODAY)]);
  await ensurePeople(householdId, TODAY);
  expect(await people()).toHaveLength(1);
  expect(await prisma.retirementAccountSettings.count()).toBe(2);
});

it("leaves later edits alone", async () => {
  await ensurePeople(householdId, TODAY);
  await prisma.retirementPlan.update({ where: { householdId }, data: { annualSpending: 55000 } });
  await prisma.retirementPerson.updateMany({ data: { retireAge: 60 } });
  await ensurePeople(householdId, TODAY);
  expect(Number((await plan()).annualSpending)).toBe(55000);
  expect(await people()).toMatchObject([{ retireAge: 60 }]);
});

it("doesn't add a second person when one already exists", async () => {
  await prisma.retirementPerson.create({ data: { householdId, name: "Sam", birthYear: 1988 } });
  await ensurePeople(householdId, TODAY);
  expect(await people()).toMatchObject([{ name: "Sam" }]);
  expect((await plan()).convertedAt).not.toBeNull();
});

it("undoes everything when it fails partway, so the next load can retry", async () => {
  await withFailingInserts("RetirementAccountSettings", async () => {
    await expect(ensurePeople(householdId, TODAY)).rejects.toThrow();
  });
  expect(await people()).toEqual([]);
  expect(await plan()).toMatchObject({ convertedAt: null, annualSpending: null });
  expect(await prisma.auditLog.count()).toBe(0);

  await ensurePeople(householdId, TODAY);
  expect(await people()).toHaveLength(1);
  expect(await prisma.retirementAccountSettings.count()).toBe(2);
  expect(Number((await plan()).annualSpending)).toBe(80000);
});

it("records the conversion once, without amounts", async () => {
  await Promise.all([ensurePeople(householdId, TODAY), ensurePeople(householdId, TODAY)]);
  const [entry, ...others] = await prisma.auditLog.findMany({ where: { householdId } });
  expect(others).toEqual([]);
  expect(entry).toMatchObject({ action: "retirement.convert", actorId: null, entityType: "RetirementPlan" });
  expect(entry.summary).toContain("Owner");
  expect(entry.summary).not.toMatch(/\d/);
});

it("still converts when the audit entry can't be saved", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  await withFailingInserts("AuditLog", () => ensurePeople(householdId, TODAY));
  expect(logged).toHaveBeenCalledOnce();
  logged.mockRestore();
  expect(await people()).toHaveLength(1);
});

it("gives an owner with no name a placeholder", async () => {
  await prisma.user.update({ where: { id: userId }, data: { name: null } });
  await ensurePeople(householdId, TODAY);
  expect(await people()).toMatchObject([{ name: "Person 1", userId }]);
});

it("converts a household with no accounts", async () => {
  await prisma.financialAccount.deleteMany();
  await ensurePeople(householdId, TODAY);
  expect(await people()).toHaveLength(1);
  expect(await prisma.retirementAccountSettings.count()).toBe(0);
});

it("leaves spending empty when neither history nor salary can supply it", async () => {
  await prisma.retirementPlan.update({ where: { householdId }, data: { currentAnnualSalary: 0 } });
  await ensurePeople(householdId, TODAY);
  expect((await people()).map((p) => Number(p.salary))).toEqual([0]);
  expect((await plan()).annualSpending).toBeNull();
});

it("leaves a plan with no birth year alone", async () => {
  await prisma.retirementPlan.update({ where: { householdId }, data: { birthYear: null } });
  await ensurePeople(householdId, TODAY);
  expect(await people()).toEqual([]);
  expect(await plan()).toMatchObject({ convertedAt: null, annualSpending: null });
});

it("marks only workplace plans with Roth in the name as Roth", async () => {
  const roth401k = await account("Work Roth 401(k)", "RETIREMENT");
  const rothIra = await account("Roth IRA", "RETIREMENT");
  await ensurePeople(householdId, TODAY);
  const settings = await prisma.retirementAccountSettings.findMany();
  const kinds = Object.fromEntries(settings.map((s) => [s.financialAccountId, [s.kind, s.isRoth]]));
  expect(kinds).toEqual({
    [k401]: ["K401", false],
    [brokerage]: ["BROKERAGE", false],
    [roth401k]: ["K401", true],
    [rothIra]: ["ROTH_IRA", false],
  });
});

it("leaves an unfinished plan alone", async () => {
  await prisma.retirementPlan.update({ where: { householdId }, data: { completedAt: null } });
  await ensurePeople(householdId, TODAY);
  expect(await people()).toEqual([]);
  expect(await plan()).toMatchObject({ convertedAt: null, annualSpending: null });
});

it("does nothing for a household without a plan", async () => {
  await prisma.retirementPlan.deleteMany();
  await ensurePeople(householdId, TODAY);
  expect(await people()).toEqual([]);
});

it("still converts when the owner is already a person in another household", async () => {
  const other = await prisma.household.create({ data: { name: "Other", ownerId: userId } });
  await prisma.retirementPerson.create({ data: { householdId: other.id, userId, name: "Owner", birthYear: 1990 } });
  await ensurePeople(householdId, TODAY);
  expect(await people()).toMatchObject([{ name: "Owner", userId: null }]);
});

it("keeps the person when their login is removed", async () => {
  await ensurePeople(householdId, TODAY);
  // Deleting the household's owner would delete the household too.
  const heir = await prisma.user.create({ data: { name: "Heir", email: "heir@test.local" } });
  await prisma.household.update({ where: { id: householdId }, data: { ownerId: heir.id } });
  await prisma.user.delete({ where: { id: userId } });
  expect(await people()).toMatchObject([{ name: "Owner", userId: null }]);
});

it("loads only real spending", async () => {
  const card = await account("Card", "CREDIT_CARD");
  const checking = await account("Checking", "CHECKING");
  const other = await makeHousehold("Other");

  await expense({ description: "Kept", accountId: checking });
  await expense({ description: "Kept card charge", accountId: card });
  await expense({ description: "Kept refund", amount: -20 });
  await expense({ description: "Transfer", accountId: checking, isTransfer: true });
  await expense({ description: "Card payment credit", amount: 75, accountId: card, type: "INCOME" });
  await expense({ description: "Pay", type: "INCOME" });
  await expense({ description: "Deleted", deletedAt: new Date() });
  await expense({ description: "Advisory fee", accountId: brokerage });
  await expense({ description: "Kept today", date: parseISODay(TODAY) });
  await expense({ description: "Not due yet", date: parseISODay("2026-12-26") });
  await expense({ description: "Kept oldest", date: parseISODay("2024-12-01") });
  await expense({ description: "Too old", date: parseISODay("2024-11-30") });
  await expense({ description: "Someone else's", householdId: other.householdId });
  const deposit = await expense({ description: "IRA deposit", accountId: checking });
  await prisma.contribution.create({
    data: {
      householdId, financialAccountId: k401, transactionId: deposit.id, amount: 50,
      source: "AFTER_TAX", date: deposit.date,
    },
  });

  const loaded = await loadSpendingTxns(householdId, TODAY);
  expect(Object.fromEntries(loaded.map((t) => [t.description, t.amount]))).toEqual({
    "Kept": 50,
    "Kept card charge": 50,
    "Kept refund": -20,
    "Kept today": 50,
    "Kept oldest": 50,
  });
});

it("pairs card payments of any age, but not ones someone took apart", async () => {
  const [checking, card] = [await account("Checking", "CHECKING"), await account("Card", "CREDIT_CARD")];
  const payment = (description: string, amount: number, date: string, over: object = {}) =>
    expense({ description, amount, accountId: checking, date: parseISODay(date), ...over });
  const credit = (amount: number, date: string, over: object = {}) =>
    expense({ description: "Credit", type: "INCOME", amount, accountId: card, date: parseISODay(date), ...over });

  await payment("Matched", 300, "2026-03-10");
  await credit(300, "2026-03-12");
  await payment("No credit", 400, "2026-03-10");
  await payment("Credit too late", 500, "2026-03-10");
  await credit(500, "2026-03-20");
  await payment("Credit deleted", 600, "2026-03-10");
  await credit(600, "2026-03-10", { deletedAt: new Date() });
  await payment("Taken apart", 700, "2026-03-10", { editedFields: ["isTransfer"] });
  await credit(700, "2026-03-10", { editedFields: ["isTransfer"] });

  const loaded = await loadSpendingTxns(householdId, TODAY);
  expect(loaded.map((t) => t.description).sort()).toEqual(["Credit deleted", "Credit too late", "No credit", "Taken apart"]);
});

it("skips only invested accounts the plan includes when loading spending", async () => {
  const checking = await account("Checking", "CHECKING");
  const setting = (financialAccountId: string, included: boolean) => ({ householdId, financialAccountId, included, kind: "OTHER" as const });
  await prisma.retirementAccountSettings.createMany({ data: [setting(brokerage, false), setting(checking, true)] });
  await expense({ description: "From 401(k)", accountId: k401 });
  await expense({ description: "From brokerage", accountId: brokerage });
  await expense({ description: "From checking", accountId: checking });
  expect((await loadSpendingTxns(householdId, TODAY)).map((t) => t.description).sort()).toEqual(["From brokerage", "From checking"]);
});

it("loads each part of a split under its own category", async () => {
  const [food, home] = [await category("Food"), await category("Home")];
  const rule = await prisma.recurringRule.create({ data: { householdId, description: "Costco" } });
  await expense({
    description: "Costco", amount: 100, recurringRuleId: rule.id,
    splits: { create: [{ categoryId: food, amount: 70 }, { categoryId: home, amount: 30 }] },
  });
  const shared = { date: "2026-11-10", description: "Costco", recurring: true };
  const loaded = await loadSpendingTxns(householdId, TODAY);
  expect(loaded.sort((a, b) => b.amount - a.amount)).toEqual([
    { ...shared, amount: 70, categoryId: food, categoryName: "Food" },
    { ...shared, amount: 30, categoryId: home, categoryName: "Home" },
  ]);
});
