"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { userTodayISO } from "@/lib/user-tz";
import type { Prisma } from "@/generated/prisma/client";
import type { AccountType } from "@/generated/prisma/enums";
import { LIABILITY_TYPES } from "@/lib/account-meta";
import { isWorkplacePlan, needsOwner } from "@/lib/retirement-plan/account-kinds";
import {
  accountSettingsSchema,
  birthYearProblem,
  cutYearProblem,
  itemSchema,
  personSchema,
  planToAgeProblem,
  planSettingsSchema,
  scheduleColumns,
  setupSchema,
  type AccountSettingsInput,
  type CutSettings,
  type ItemInput,
  type PersonInput,
  type PlanSettingsInput,
  type SetupInput,
} from "@/lib/retirement-plan/inputs";
import { PLAN_DEFAULTS } from "@/lib/retirement-plan/types";

const MAX_ITEMS = 30;

async function ownedPerson(householdId: string, id: string) {
  const person = await prisma.retirementPerson.findFirst({
    where: { id, householdId },
    select: { id: true, name: true, birthYear: true },
  });
  if (!person) throw new UserError("Person not found");
  return person;
}

/**
 * A login labels one person at most. The second lookup covers every household
 * because the link is unique across all of them.
 */
async function assertLoginFree(
  householdId: string,
  userId: string,
  personId: string | null,
  db: Prisma.TransactionClient = prisma,
): Promise<void> {
  const member = await db.householdMember.findFirst({ where: { householdId, userId }, select: { id: true } });
  if (!member) throw new UserError("Login not found");
  const linked = await db.retirementPerson.findFirst({
    where: { userId, ...(personId ? { id: { not: personId } } : {}) },
    select: { id: true },
  });
  if (linked) throw new UserError("That login is already linked to another person.");
}

async function currentYear(): Promise<number> {
  return Number((await userTodayISO()).slice(0, 4));
}

async function assertPlanHasYearsLeft(birthYears: number[], planToAge: number): Promise<void> {
  const problem = planToAgeProblem(birthYears, planToAge, await currentYear());
  if (problem) throw new UserError(problem);
}

async function assertBorn(birthYear: number): Promise<void> {
  const problem = birthYearProblem(birthYear, await currentYear());
  if (problem) throw new UserError(problem);
}

async function assertCutAhead(next: CutSettings, saved: CutSettings | null): Promise<void> {
  const problem = cutYearProblem(next, saved, await currentYear());
  if (problem) throw new UserError(problem);
}

function assertNotDebt(type: AccountType): void {
  if (LIABILITY_TYPES.includes(type)) {
    throw new UserError("Money you owe can't be counted as retirement savings.");
  }
}

/** The form hides fields that don't apply to a kind, so don't keep what they last held. */
function accountColumns({
  included,
  kind,
  isRoth,
  governmental,
  rothContributions,
}: Omit<z.output<typeof accountSettingsSchema>, "personId">) {
  return {
    included,
    kind,
    isRoth: isWorkplacePlan(kind) && isRoth,
    governmental: kind === "K457B" ? governmental : true,
    rothContributions: kind === "ROTH_IRA" ? rothContributions : 0,
  };
}

async function savedPlanToAge(householdId: string): Promise<number> {
  const plan = await prisma.retirementPlan.findUnique({ where: { householdId }, select: { planToAge: true } });
  return plan?.planToAge ?? PLAN_DEFAULTS.planToAge;
}

export async function savePersonAction(
  id: string | null,
  input: PersonInput,
): Promise<ActionResult<{ id: string }>> {
  if (isDemoMode()) return { ok: true, data: { id: id ?? "demo" } };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = personSchema.parse(input);
    await assertBorn(data.birthYear);
    if (id) await ownedPerson(householdId, id);
    if (data.userId) await assertLoginFree(householdId, data.userId, id);

    const people = await prisma.retirementPerson.findMany({
      where: { householdId },
      select: { id: true, birthYear: true, sortOrder: true },
    });
    const others = people.filter((p) => p.id !== id).map((p) => p.birthYear);
    await assertPlanHasYearsLeft([...others, data.birthYear], await savedPlanToAge(householdId));

    const saved = id
      ? await prisma.retirementPerson.update({ where: { id, householdId }, data, select: { id: true } })
      : await prisma.$transaction(async (tx) => {
          // A plan made for one person is single by default, so assume a couple files jointly, as setup does.
          if (people.length === 1) {
            await tx.retirementPlan.updateMany({
              where: { householdId, filingStatus: "SINGLE" },
              data: { filingStatus: "MARRIED_JOINT" },
            });
          }
          return tx.retirementPerson.create({
            data: { ...data, householdId, sortOrder: Math.max(-1, ...people.map((p) => p.sortOrder)) + 1 },
            select: { id: true },
          });
        });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.person.save",
      entityType: "RetirementPerson",
      entityId: saved.id,
      summary: data.name,
    });
    revalidatePath("/retirement");
    return { id: saved.id };
  });
}

/** Their accounts stay, without an owner. Their dated items go with them. */
export async function deletePersonAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const person = await ownedPerson(householdId, id);
    const people = await prisma.retirementPerson.findMany({
      where: { householdId },
      select: { id: true, birthYear: true },
    });
    const others = people.filter((p) => p.id !== id).map((p) => p.birthYear);
    if (others.length === 0) throw new UserError("A plan needs at least one person.");
    await assertPlanHasYearsLeft(others, await savedPlanToAge(householdId));

    await prisma.retirementPerson.delete({ where: { id, householdId } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.person.delete",
      entityType: "RetirementPerson",
      entityId: id,
      summary: person.name,
    });
    revalidatePath("/retirement");
  });
}

export async function saveAccountSettingsAction(
  accountId: string,
  input: AccountSettingsInput,
): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = accountSettingsSchema.parse(input);
    const account = await prisma.financialAccount.findFirst({
      where: { id: accountId, householdId },
      select: { name: true, type: true },
    });
    if (!account) throw new UserError("Account not found");
    assertNotDebt(account.type);

    if (data.personId) {
      await ownedPerson(householdId, data.personId);
    } else if (data.included) {
      if (needsOwner(data.kind)) throw new UserError("This kind of account belongs to one person.");
      const percentSchedules = await prisma.contributionSchedule.count({
        where: { householdId, financialAccountId: accountId, basis: "PERCENT_OF_SALARY", archived: false },
      });
      if (percentSchedules > 0) {
        throw new UserError("This account has a percent-of-salary contribution, so it needs one owner.");
      }
    }

    const row = { personId: data.personId, ...accountColumns(data) };
    await prisma.retirementAccountSettings.upsert({
      where: { financialAccountId: accountId },
      create: { ...row, householdId, financialAccountId: accountId },
      update: row,
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.account.save",
      entityType: "FinancialAccount",
      entityId: accountId,
      summary: account.name,
    });
    revalidatePath("/retirement");
  });
}

// Names whose item it is, not the item: people type amounts into item names.
function itemSummary(kind: string, person: { name: string } | null): string {
  return `${kind === "income" ? "Income" : "Cost"} for ${person?.name ?? "the household"}`;
}

export async function saveItemAction(
  id: string | null,
  input: ItemInput,
): Promise<ActionResult<{ id: string }>> {
  if (isDemoMode()) return { ok: true, data: { id: id ?? "demo" } };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = itemSchema.parse(input);
    if (id) {
      const existing = await prisma.retirementItem.findFirst({ where: { id, householdId }, select: { id: true } });
      if (!existing) throw new UserError("Item not found");
    } else if ((await prisma.retirementItem.count({ where: { householdId } })) >= MAX_ITEMS) {
      throw new UserError(`A plan can have up to ${MAX_ITEMS} dated items.`);
    }
    const person = data.personId ? await ownedPerson(householdId, data.personId) : null;
    if (
      person &&
      data.start.type === "age" &&
      data.end.type === "year" &&
      data.end.year < person.birthYear + data.start.age
    ) {
      throw new UserError(`The end year can't be before ${person.name} turns ${data.start.age}.`);
    }

    const saved = id
      ? await prisma.retirementItem.update({ where: { id, householdId }, data, select: { id: true } })
      : await prisma.retirementItem.create({ data: { ...data, householdId }, select: { id: true } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.item.save",
      entityType: "RetirementItem",
      entityId: saved.id,
      summary: itemSummary(data.kind, person),
    });
    revalidatePath("/retirement");
    return { id: saved.id };
  });
}

export async function deleteItemAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const item = await prisma.retirementItem.findFirst({
      where: { id, householdId },
      select: { kind: true, person: { select: { name: true } } },
    });
    if (!item) throw new UserError("Item not found");
    await prisma.retirementItem.delete({ where: { id, householdId } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.item.delete",
      entityType: "RetirementItem",
      entityId: id,
      summary: itemSummary(item.kind, item.person),
    });
    revalidatePath("/retirement");
  });
}

export async function savePlanSettingsAction(input: PlanSettingsInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = planSettingsSchema.parse(input);
    const saved = await prisma.retirementPlan.findUnique({
      where: { householdId },
      select: { ssCutPercent: true, ssCutStartYear: true },
    });
    await assertCutAhead(data, saved && { ...saved, ssCutPercent: Number(saved.ssCutPercent) });
    const people = await prisma.retirementPerson.findMany({ where: { householdId }, select: { birthYear: true } });
    await assertPlanHasYearsLeft(people.map((p) => p.birthYear), data.planToAge);

    await prisma.retirementPlan.upsert({
      where: { householdId },
      create: { ...data, householdId },
      update: data,
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.settings.save",
      entityType: "RetirementPlan",
      summary: "Plan settings",
    });
    revalidatePath("/retirement");
  });
}

/** Dismisses the one-time card that lists what an old plan was converted to. */
export async function confirmReviewAction(): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const { count } = await prisma.retirementPlan.updateMany({
      where: { householdId },
      data: { reviewedAt: new Date() },
    });
    if (count === 0) throw new UserError("Plan not found");
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.settings.save",
      entityType: "RetirementPlan",
      summary: "Confirmed the converted plan",
    });
    revalidatePath("/retirement");
  });
}

/**
 * Saves a household's first plan, all of it or none. Whether one is already set
 * up is judged by people, not completedAt: a completed plan with no birth year
 * can't be converted, so it comes through here too.
 */
export async function finishSetupAction(input: SetupInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const data = setupSchema.parse(input);
    for (const person of data.people) await assertBorn(person.birthYear);
    await assertPlanHasYearsLeft(data.people.map((p) => p.birthYear), data.settings.planToAge);
    await assertCutAhead(data.settings, null);
    const logins = data.people.flatMap((p) => p.userId ?? []);
    if (new Set(logins).size < logins.length) throw new UserError("Each login can be linked to one person.");

    await prisma.$transaction(async (tx) => {
      // Saving the plan first locks its row, so a second submission waits here
      // and then finds the people.
      const now = new Date();
      const plan = {
        ...data.settings,
        // Unused here, but the version before people existed needs it to open the plan.
        birthYear: data.people[0].birthYear,
        completedAt: now,
        convertedAt: now,
        reviewedAt: now,
      };
      await tx.retirementPlan.upsert({ where: { householdId }, create: { ...plan, householdId }, update: plan });
      if ((await tx.retirementPerson.count({ where: { householdId } })) > 0) {
        throw new UserError("This plan is already set up.");
      }

      for (const login of logins) await assertLoginFree(householdId, login, null, tx);
      const personIds: string[] = [];
      for (const [sortOrder, person] of data.people.entries()) {
        const { id } = await tx.retirementPerson.create({
          data: { ...person, householdId, sortOrder },
          select: { id: true },
        });
        personIds.push(id);
      }
      await saveSetupAccounts(tx, householdId, data, personIds);
    });

    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.setup",
      entityType: "RetirementPlan",
      summary: `Set up the retirement plan for ${data.people.map((p) => p.name).join(", ")}`,
    });
    revalidatePath("/retirement");
    revalidatePath("/networth");
    revalidatePath("/");
  });
}

async function saveSetupAccounts(
  tx: Prisma.TransactionClient,
  householdId: string,
  { accounts, schedules, matches }: z.output<typeof setupSchema>,
  personIds: string[],
): Promise<void> {
  const ids = [...new Set([...accounts, ...schedules, ...matches].map((row) => row.financialAccountId))];
  const found = await tx.financialAccount.findMany({
    where: { householdId, id: { in: ids } },
    select: { id: true, name: true, type: true },
  });
  if (found.length < ids.length) throw new UserError("Account not found");
  for (const { type } of found) assertNotDebt(type);
  const names = new Map(found.map((a) => [a.id, a.name]));

  const ownerOf = new Map<string, string | null>();
  for (const { financialAccountId, owner, included, kind } of accounts) {
    const personId = owner === null ? null : personIds[owner];
    if (personId === undefined || (included && personId === null && needsOwner(kind))) {
      throw new UserError(`Choose who owns ${names.get(financialAccountId)}.`);
    }
    ownerOf.set(financialAccountId, personId);
  }

  // Schedules can predate setup, from a plan that was never finished.
  const earlier = await tx.contributionSchedule.findMany({
    where: {
      householdId,
      basis: "PERCENT_OF_SALARY",
      archived: false,
      financialAccountId: { in: accounts.filter((a) => a.included).map((a) => a.financialAccountId) },
    },
    select: { financialAccountId: true },
  });
  for (const { financialAccountId } of [...earlier, ...schedules.filter((s) => s.basis === "PERCENT_OF_SALARY")]) {
    if (ownerOf.get(financialAccountId)) continue;
    throw new UserError(
      `${names.get(financialAccountId)} has a percent-of-salary contribution, so it needs one owner.`,
    );
  }

  await tx.retirementAccountSettings.deleteMany({
    where: { householdId, financialAccountId: { in: accounts.map((a) => a.financialAccountId) } },
  });
  await tx.retirementAccountSettings.createMany({
    data: accounts.map(({ financialAccountId, ...account }) => ({
      ...accountColumns(account),
      householdId,
      financialAccountId,
      personId: ownerOf.get(financialAccountId),
    })),
  });
  await tx.contributionSchedule.createMany({
    data: schedules.map((schedule) => ({ ...scheduleColumns(schedule), householdId })),
  });
  for (const { financialAccountId, tiers, annualCap = null } of matches) {
    await tx.employerMatch.upsert({
      where: { financialAccountId },
      create: { householdId, financialAccountId, tiers, annualCap },
      update: { tiers, annualCap },
    });
  }
}
