"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { assertOwned } from "@/lib/ownership";
import { parseISODay } from "@/lib/dates";
import { moneyInput } from "@/lib/money";
import {
  contributionSourceSchema,
  employerMatchSchema,
  scheduleColumns,
  scheduleSchema,
  type EmployerMatchInput,
  type ScheduleInput,
} from "@/lib/retirement-plan/inputs";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";

const CURRENT_YEAR = new Date().getUTCFullYear();

const contributionSchema = z.object({
  financialAccountId: z.string().min(1),
  date: z.string().min(1),
  amount: moneyInput.pipe(z.number().positive("Amount must be greater than zero")),
  source: contributionSourceSchema,
  // Only meaningful when it differs from the deposit year; null means "use the
  // deposit year". Bounded to the deposit year or the one before it, since
  // that's the only backdating the IRS allows.
  taxYear: z.coerce.number().int().min(1900).max(CURRENT_YEAR + 1).optional().nullable(),
  transactionId: z.string().optional().nullable(),
  note: z.string().max(200).optional().nullable(),
});

// A zero amount clears the row rather than storing it, so "I contributed
// nothing to Roth this year" and "I haven't filled this in" stay the same state.
const ytdContributionSchema = z.object({
  financialAccountId: z.string().min(1),
  year: z.coerce.number().int().min(1900).max(CURRENT_YEAR + 1),
  entries: z
    .array(
      z.object({
        source: contributionSourceSchema,
        amount: moneyInput.pipe(z.number().min(0)),
      }),
    )
    .min(1),
});

export type ContributionInput = z.input<typeof contributionSchema>;
export type YtdContributionInput = z.input<typeof ytdContributionSchema>;

/** Throws unless the account exists and belongs to the household. */
async function ownedAccount(householdId: string, financialAccountId: string): Promise<{ name: string }> {
  const found = await prisma.financialAccount.findFirst({
    where: { id: financialAccountId, householdId },
    select: { name: true },
  });
  if (!found) throw new UserError("Account not found");
  return found;
}

/**
 * A percent-of-salary schedule reads its owner's salary. Skipped until the
 * household has people, who are the only possible owners.
 */
async function assertSalaryKnown(householdId: string, data: z.output<typeof scheduleSchema>): Promise<void> {
  if (data.basis !== "PERCENT_OF_SALARY") return;
  if ((await prisma.retirementPerson.count({ where: { householdId } })) === 0) return;
  const settings = await prisma.retirementAccountSettings.findFirst({
    where: { householdId, financialAccountId: data.financialAccountId },
    select: { personId: true },
  });
  if (!settings?.personId) throw new UserError("Choose who owns this account first.");
}

export async function createContributionAction(input: ContributionInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = contributionSchema.parse(input);
    const account = await ownedAccount(householdId, data.financialAccountId);
    await assertOwned(householdId, { transactionId: data.transactionId });
    const date = parseISODay(data.date);

    // Store the designation only when it actually differs from the deposit
    // year, so the fallback stays the single source of truth for the common case.
    const depositYear = date.getUTCFullYear();
    let taxYear: number | null = null;
    if (data.taxYear != null && data.taxYear !== depositYear) {
      if (data.taxYear !== depositYear - 1) {
        throw new UserError("A contribution can only count toward its deposit year or the one before it");
      }
      taxYear = data.taxYear;
    }

    const saved = await prisma.contribution.create({
      data: {
        householdId,
        financialAccountId: data.financialAccountId,
        date,
        amount: data.amount,
        source: data.source,
        taxYear,
        transactionId: data.transactionId || null,
        note: data.note || null,
      },
      select: { id: true },
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.contribution.save",
      entityType: "Contribution",
      entityId: saved.id,
      summary: account.name,
    });
    revalidatePaths();
  });
}

export async function deleteContributionAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const existing = await prisma.contribution.findFirst({
      where: { id, householdId },
      select: { financialAccount: { select: { name: true } } },
    });
    if (!existing) throw new UserError("Contribution not found");
    await prisma.contribution.delete({ where: { id } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.contribution.delete",
      entityType: "Contribution",
      entityId: id,
      summary: existing.financialAccount.name,
    });
    revalidatePaths();
  });
}

export async function createScheduleAction(input: ScheduleInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = scheduleSchema.parse(input);
    const account = await ownedAccount(householdId, data.financialAccountId);
    await assertSalaryKnown(householdId, data);
    const saved = await prisma.contributionSchedule.create({
      data: { householdId, ...scheduleColumns(data) },
      select: { id: true },
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.schedule.save",
      entityType: "ContributionSchedule",
      entityId: saved.id,
      summary: account.name,
    });
    revalidatePaths();
  });
}

/**
 * Edits an existing schedule in place. Switching basis clears the field the new
 * basis doesn't use, so a row never carries both a stale dollar amount and a
 * percent.
 */
export async function updateScheduleAction(
  id: string,
  input: ScheduleInput,
): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = scheduleSchema.parse(input);
    const existing = await prisma.contributionSchedule.findFirst({ where: { id, householdId } });
    if (!existing) throw new UserError("Schedule not found");
    const account = await ownedAccount(householdId, data.financialAccountId);
    await assertSalaryKnown(householdId, data);
    await prisma.contributionSchedule.update({
      where: { id },
      data: scheduleColumns(data),
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.schedule.save",
      entityType: "ContributionSchedule",
      entityId: id,
      summary: account.name,
    });
    revalidatePaths();
  });
}

/** Archives rather than deletes, so past contributions keep their schedule link. */
export async function deleteScheduleAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const existing = await prisma.contributionSchedule.findFirst({
      where: { id, householdId },
      select: { financialAccount: { select: { name: true } } },
    });
    if (!existing) throw new UserError("Schedule not found");
    await prisma.contributionSchedule.update({ where: { id }, data: { archived: true } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.schedule.delete",
      entityType: "ContributionSchedule",
      entityId: id,
      summary: existing.financialAccount.name,
    });
    revalidatePaths();
  });
}

/**
 * Saves hand-entered YTD totals for one account and year, replacing whatever
 * was there for the sources in `entries`. Zero amounts delete their row so the
 * "any row exists" override check in computeContributionLimits stays honest.
 */
export async function saveYtdContributionsAction(
  input: YtdContributionInput,
): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = ytdContributionSchema.parse(input);
    const account = await ownedAccount(householdId, data.financialAccountId);

    const { financialAccountId, year } = data;
    await prisma.$transaction(
      data.entries.map(({ source, amount }) =>
        amount > 0
          ? prisma.ytdContribution.upsert({
              where: {
                householdId_year_financialAccountId_source: {
                  householdId,
                  year,
                  financialAccountId,
                  source,
                },
              },
              create: { householdId, year, financialAccountId, source, amount },
              update: { amount },
            })
          : prisma.ytdContribution.deleteMany({
              where: { householdId, year, financialAccountId, source },
            }),
      ),
    );
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.ytd.save",
      entityType: "YtdContribution",
      summary: `${account.name} for ${year}`,
    });
    revalidatePaths();
  });
}

/** Drops every YTD total for a year, handing the limit bars back to the contribution log. */
export async function clearYtdContributionsAction(year: number): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const { count } = await prisma.ytdContribution.deleteMany({ where: { householdId, year } });
    if (count > 0) {
      await recordAudit({
        householdId,
        actorId: userId,
        action: "retirement.ytd.delete",
        entityType: "YtdContribution",
        summary: `All accounts for ${year}`,
      });
    }
    revalidatePaths();
  });
}

export async function saveEmployerMatchAction(
  input: EmployerMatchInput,
): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = employerMatchSchema.parse(input);
    const account = await ownedAccount(householdId, data.financialAccountId);
    const saved = await prisma.employerMatch.upsert({
      where: { financialAccountId: data.financialAccountId },
      create: {
        householdId,
        financialAccountId: data.financialAccountId,
        tiers: data.tiers,
        annualCap: data.annualCap ?? null,
      },
      update: { tiers: data.tiers, annualCap: data.annualCap ?? null },
      select: { id: true },
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.match.save",
      entityType: "EmployerMatch",
      entityId: saved.id,
      summary: account.name,
    });
    revalidatePaths();
  });
}

function revalidatePaths() {
  revalidatePath("/retirement");
  revalidatePath("/networth");
  revalidatePath("/");
}
