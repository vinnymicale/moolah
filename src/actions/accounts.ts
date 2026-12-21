"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { parseISODay } from "@/lib/dates";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { AccountType } from "@/generated/prisma/enums";
import { moneyInput, toCents } from "@/lib/money";
import { recordBalance } from "@/lib/snapshots";
import { userTodayISO } from "@/lib/user-tz";

const LIABILITY_TYPES: AccountType[] = ["CREDIT_CARD", "LOAN", "OTHER_LIABILITY"];

const accountSchema = z.object({
  name: z.string().min(1, "Name is required").max(80),
  type: z.enum(AccountType),
  institution: z.string().max(80).optional().nullable(),
  currentBalance: moneyInput.pipe(z.number().finite()),
  includeInCash: z.boolean().optional().default(false),
  includeInNetWorth: z.boolean().optional().default(true),
  includeInDebtPlanner: z.boolean().optional().default(true),
  color: z.string().max(20).optional(),
  // Debt-only - sent for liability accounts to power the payoff planner.
  interestRate: z.coerce.number().min(0).max(100).optional().nullable(),
  minimumPayment: moneyInput.pipe(z.number().min(0).finite()).optional().nullable(),
  // Installment-loan only - drives the amortization schedule.
  termMonths: z.coerce.number().int().min(1).max(1200).optional().nullable(),
  originationDate: z.string().optional().nullable(),
});

export type AccountInput = z.input<typeof accountSchema>;

function isAssetType(type: AccountType): boolean {
  return !LIABILITY_TYPES.includes(type);
}

/** Debt fields apply only to liabilities; nulled/defaulted for assets. */
function debtFields(type: AccountType, data: z.infer<typeof accountSchema>) {
  if (isAssetType(type)) {
    return {
      interestRate: null,
      minimumPayment: null,
      termMonths: null,
      originationDate: null,
      includeInDebtPlanner: true,
    };
  }
  return {
    interestRate: data.interestRate ?? null,
    minimumPayment: data.minimumPayment ?? null,
    termMonths: data.termMonths ?? null,
    originationDate: data.originationDate ? parseISODay(data.originationDate) : null,
    includeInDebtPlanner: data.includeInDebtPlanner ?? true,
  };
}

async function ownedAccount(id: string, householdId: string) {
  const acct = await prisma.financialAccount.findFirst({ where: { id, householdId } });
  if (!acct) throw new UserError("Account not found");
  return acct;
}

export async function createAccountAction(input: AccountInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_ACCOUNTS");
    const data = accountSchema.parse(input);
    const created = await prisma.financialAccount.create({
      data: {
        householdId,
        name: data.name,
        type: data.type,
        institution: data.institution || null,
        currentBalance: data.currentBalance,
        isAsset: isAssetType(data.type),
        includeInCash: data.includeInCash ?? false,
        includeInNetWorth: data.includeInNetWorth ?? true,
        color: data.color || "#64748b",
        ...debtFields(data.type, data),
      },
    });
    await recordBalance(created.id, data.currentBalance, await userTodayISO());
    await recordAudit({
      householdId,
      actorId: userId,
      action: "account.create",
      entityType: "FinancialAccount",
      entityId: created.id,
      summary: created.name,
    });
    revalidatePath("/accounts");
    revalidatePath("/");
  });
}

export async function updateAccountAction(id: string, input: AccountInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_ACCOUNTS");
    const existing = await ownedAccount(id, householdId);
    const data = accountSchema.parse(input);
    await prisma.financialAccount.update({
      where: { id },
      data: {
        name: data.name,
        type: data.type,
        institution: data.institution || null,
        currentBalance: data.currentBalance,
        isAsset: isAssetType(data.type),
        includeInCash: data.includeInCash ?? false,
        includeInNetWorth: data.includeInNetWorth ?? true,
        color: data.color || "#64748b",
        ...debtFields(data.type, data),
      },
    });
    if (toCents(existing.currentBalance) !== toCents(data.currentBalance)) {
      await recordBalance(id, data.currentBalance, await userTodayISO());
    }
    revalidatePath("/accounts");
    revalidatePath("/");
  });
}

const debtTermsSchema = z.object({
  interestRate: z.coerce.number().min(0).max(100),
  minimumPayment: moneyInput.pipe(z.number().min(0).finite()),
  // Optional: only installment loans carry a fixed term. Empty string clears it.
  termMonths: z
    .union([z.literal(""), z.coerce.number().int().min(1).max(1200)])
    .optional()
    .nullable(),
  originationDate: z.string().optional().nullable(),
});

export type DebtTermsInput = z.input<typeof debtTermsSchema>;

/** Update only the payoff-planner terms (APR + minimum) for a liability. */
export async function updateDebtTermsAction(id: string, input: DebtTermsInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_ACCOUNTS");
    const acct = await ownedAccount(id, householdId);
    if (isAssetType(acct.type)) throw new UserError("Only debt accounts have payoff terms.");
    const data = debtTermsSchema.parse(input);
    await prisma.financialAccount.update({
      where: { id },
      data: {
        interestRate: data.interestRate,
        minimumPayment: data.minimumPayment,
        termMonths: data.termMonths ? data.termMonths : null,
        originationDate: data.originationDate ? parseISODay(data.originationDate) : null,
      },
    });
    revalidatePath("/debt");
    revalidatePath("/accounts");
  });
}

export async function archiveAccountAction(id: string, archived = true): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_ACCOUNTS");
    const account = await ownedAccount(id, householdId);
    // The history line shows an archived account up to its last snapshot.
    if (archived) await recordBalance(id, Number(account.currentBalance), await userTodayISO());
    await prisma.financialAccount.update({ where: { id }, data: { archived } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: archived ? "account.archive" : "account.unarchive",
      entityType: "FinancialAccount",
      entityId: id,
      summary: account.name,
    });
    revalidatePath("/accounts");
  });
}

export async function deleteAccountAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_ACCOUNTS");
    const account = await ownedAccount(id, householdId);
    await prisma.financialAccount.delete({ where: { id } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "account.delete",
      entityType: "FinancialAccount",
      entityId: id,
      summary: account.name,
    });
    revalidatePath("/accounts");
    revalidatePath("/");
  });
}

const snapshotSchema = z.object({
  accountId: z.string().min(1),
  balance: moneyInput.pipe(z.number().finite()),
  date: z.string().min(1),
  note: z.string().max(200).optional().nullable(),
  setCurrent: z.boolean().optional().default(true),
});

export type SnapshotInput = z.input<typeof snapshotSchema>;

export async function addSnapshotAction(input: SnapshotInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_ACCOUNTS");
    const data = snapshotSchema.parse(input);
    await ownedAccount(data.accountId, householdId);
    const date = parseISODay(data.date);
    await prisma.accountSnapshot.upsert({
      where: { accountId_date: { accountId: data.accountId, date } },
      create: { accountId: data.accountId, balance: data.balance, date, note: data.note || null },
      update: { balance: data.balance, note: data.note || null },
    });
    if (data.setCurrent ?? true) {
      await prisma.financialAccount.update({
        where: { id: data.accountId },
        data: { currentBalance: data.balance },
      });
    }
    revalidatePath("/accounts");
    revalidatePath("/trends");
    revalidatePath("/");
  });
}

export async function deleteSnapshotAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_ACCOUNTS");
    const snap = await prisma.accountSnapshot.findFirst({ where: { id, account: { householdId } } });
    if (!snap) throw new UserError("Snapshot not found");
    await prisma.accountSnapshot.delete({ where: { id } });
    revalidatePath("/accounts");
    revalidatePath("/trends");
  });
}
