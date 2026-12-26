"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { userTodayISO } from "@/lib/user-tz";
import { LIABILITY_TYPES } from "@/lib/account-meta";
import { isWorkplacePlan, needsOwner } from "@/lib/retirement-plan/account-kinds";
import {
  accountSettingsSchema,
  itemSchema,
  personSchema,
  planSettingsSchema,
  type AccountSettingsInput,
  type ItemInput,
  type PersonInput,
  type PlanSettingsInput,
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
async function assertLoginFree(householdId: string, userId: string, personId: string | null): Promise<void> {
  const member = await prisma.householdMember.findFirst({ where: { householdId, userId }, select: { id: true } });
  if (!member) throw new UserError("Login not found");
  const linked = await prisma.retirementPerson.findFirst({
    where: { userId, ...(personId ? { id: { not: personId } } : {}) },
    select: { id: true },
  });
  if (linked) throw new UserError("That login is already linked to another person.");
}

async function currentYear(): Promise<number> {
  return Number((await userTodayISO()).slice(0, 4));
}

/** The plan runs until the youngest person reaches the plan-to age. One already over would read as 100% safe. */
async function assertPlanHasYearsLeft(birthYears: number[], planToAge: number): Promise<void> {
  if (birthYears.length === 0) return;
  const age = (await currentYear()) - Math.max(...birthYears);
  if (planToAge <= age) {
    throw new UserError(`The plan-to age must be above the youngest person's age, ${age}.`);
  }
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
    if (data.birthYear > (await currentYear())) throw new UserError("Birth year can't be in the future.");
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
      : await prisma.retirementPerson.create({
          data: { ...data, householdId, sortOrder: Math.max(-1, ...people.map((p) => p.sortOrder)) + 1 },
          select: { id: true },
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
    if (LIABILITY_TYPES.includes(account.type)) {
      throw new UserError("Money you owe can't be counted as retirement savings.");
    }

    if (data.personId) {
      await ownedPerson(householdId, data.personId);
    } else {
      if (needsOwner(data.kind)) throw new UserError("This kind of account belongs to one person.");
      const percentSchedules = await prisma.contributionSchedule.count({
        where: { householdId, financialAccountId: accountId, basis: "PERCENT_OF_SALARY", archived: false },
      });
      if (percentSchedules > 0) {
        throw new UserError("This account has a percent-of-salary contribution, so it needs one owner.");
      }
    }

    // The form hides fields that don't apply to a kind, so don't keep what they last held.
    const row = {
      ...data,
      isRoth: isWorkplacePlan(data.kind) && data.isRoth,
      governmental: data.kind === "K457B" ? data.governmental : true,
      rothContributions: data.kind === "ROTH_IRA" ? data.rothContributions : 0,
    };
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
    // With no cut the year does nothing, and a passed one mustn't block saving the rest.
    if (data.ssCutPercent > 0 && data.ssCutStartYear < (await currentYear())) {
      throw new UserError("The Social Security cut can't start before this year.");
    }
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
