"use server";

import { isDeepStrictEqual } from "node:util";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { recordAudit } from "@/lib/audit";
import { isDemoMode } from "@/lib/demo-guard";
import type { Prisma, RetirementPlan } from "@/generated/prisma/client";
import { requireCapability } from "@/lib/household";
import { toNumber } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { cutYearProblem, personSchema, planSettingsSchema } from "@/lib/retirement-plan/inputs";
import { readItem } from "@/lib/retirement-plan/item-row";
import { overridesSchema, planBasis, type PlanBasis, type ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { userTodayISO } from "@/lib/user-tz";

const MAX_SCENARIOS = 20;
const NAME_TAKEN = "You already have a scenario with that name.";
const SCENARIO_DELETED = "Someone deleted this scenario. Use Save as new to keep your changes.";
const SCENARIO_CHANGED =
  "Someone else changed this scenario. Use Save as new with a different name to keep your changes, or open it again to see theirs.";
const PLAN_CHANGED = "The plan has changed. Check the changes again.";
const removedMeanwhile = (what: string) =>
  `Someone removed ${what} this scenario uses. Check the changes and try again.`;

/** Which version of a scenario someone has. It goes stale once anyone saves over it. */
export interface ScenarioVersion {
  id: string;
  updatedAt: string;
}

const errorCode = (e: unknown) => (e as { code?: string }).code;

// Applying writes into the plan, so each value has to pass the rule its form field has,
// and saving checks the same field rules as applying.
// What-ifs with nowhere to be saved (extra savings, stopping contributions) are dropped.
const appliedSchema = z.object({
  people: z
    .record(
      z.string(),
      z.object({
        retireAge: personSchema.shape.retireAge.optional(),
        claimAge: personSchema.shape.claimAge.optional(),
        healthcarePre65: personSchema.shape.healthcarePre65.optional(),
      }),
    )
    .optional(),
  annualSpending: planSettingsSchema.shape.annualSpending.optional(),
  expectedReturn: planSettingsSchema.shape.expectedReturn.optional(),
  ssCutPercent: planSettingsSchema.shape.ssCutPercent.optional(),
  ssCutStartYear: planSettingsSchema.shape.ssCutStartYear.optional(),
});

function parseOverrides(input: ScenarioOverrides) {
  // The form rules go first so their messages win over the generic range errors.
  const applied = appliedSchema.parse(input);
  return { overrides: overridesSchema.parse(input), applied };
}

async function checkOwnIds(householdId: string, overrides: ScenarioOverrides): Promise<void> {
  const personIds = Object.keys(overrides.people ?? {});
  if (personIds.length > 0) {
    const found = await prisma.retirementPerson.findMany({
      where: { householdId, id: { in: personIds } },
      select: { id: true },
    });
    if (found.length !== personIds.length) throw new UserError(removedMeanwhile("a person"));
  }
  const itemIds = Object.keys(overrides.items ?? {});
  if (itemIds.length > 0) {
    const found = await prisma.retirementItem.findMany({
      where: { householdId, id: { in: itemIds } },
      select: { id: true },
    });
    if (found.length !== itemIds.length) throw new UserError(removedMeanwhile("an item"));
  }
}

async function checkVersion(householdId: string, { id, updatedAt }: ScenarioVersion): Promise<void> {
  const saved = await prisma.retirementScenario.findFirst({ where: { id, householdId } });
  if (!saved) throw new UserError(SCENARIO_DELETED);
  if (saved.updatedAt.toISOString() !== updatedAt) throw new UserError(SCENARIO_CHANGED);
}

/**
 * Creates a scenario when `replacing` is null, otherwise saves over that version of one.
 * The new version comes back, or null in the demo, which saves nothing.
 */
export async function saveScenarioAction(
  replacing: ScenarioVersion | null,
  input: { name: string; overrides: ScenarioOverrides },
): Promise<ActionResult<ScenarioVersion | null>> {
  if (isDemoMode()) return { ok: true, data: null };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const name = personSchema.shape.name.parse(input.name);
    const { overrides } = parseOverrides(input.overrides);
    if (replacing) await checkVersion(householdId, replacing);
    await checkOwnIds(householdId, overrides);
    if (!replacing && (await prisma.retirementScenario.count({ where: { householdId } })) >= MAX_SCENARIOS) {
      throw new UserError(`You can save up to ${MAX_SCENARIOS} scenarios. Delete one first.`);
    }
    const namesake = await prisma.retirementScenario.findFirst({
      where: { householdId, name, ...(replacing ? { id: { not: replacing.id } } : {}) },
      select: { id: true },
    });
    if (namesake) throw new UserError(NAME_TAKEN);

    let saved: { id: string; updatedAt: Date };
    try {
      saved = replacing
        ? await prisma.retirementScenario.update({
            where: { id: replacing.id, householdId, updatedAt: new Date(replacing.updatedAt) },
            data: { name, overrides },
          })
        : await prisma.retirementScenario.create({
            data: { householdId, createdById: userId, name, overrides },
          });
    } catch (e) {
      // Someone else took the name, or saved this scenario, between the checks above and the write.
      if (errorCode(e) === "P2002") throw new UserError(NAME_TAKEN);
      if (errorCode(e) === "P2025") throw new UserError(SCENARIO_CHANGED);
      throw e;
    }
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.scenario.save",
      entityType: "RetirementScenario",
      entityId: saved.id,
      // Names often hold amounts, so they stay out of the log.
      summary: "Saved a retirement scenario",
    });
    revalidatePath("/retirement");
    return { id: saved.id, updatedAt: saved.updatedAt.toISOString() };
  });
}

export async function deleteScenarioAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const saved = await prisma.retirementScenario.findFirst({ where: { id, householdId } });
    if (!saved) throw new UserError("Someone already deleted this scenario.");
    await prisma.retirementScenario.delete({ where: { id, householdId } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.scenario.delete",
      entityType: "RetirementScenario",
      entityId: id,
      summary: "Deleted a retirement scenario",
    });
    revalidatePath("/retirement");
  });
}

/** The saved plan's side of these changes, read in the transaction that will write them. */
async function savedBasis(
  tx: Prisma.TransactionClient,
  householdId: string,
  plan: RetirementPlan,
  overrides: ScenarioOverrides,
): Promise<PlanBasis> {
  const among = (ids: object | undefined) => ({ where: { householdId, id: { in: Object.keys(ids ?? {}) } } });
  const people = overrides.people ? await tx.retirementPerson.findMany(among(overrides.people)) : [];
  const items = overrides.items ? await tx.retirementItem.findMany(among(overrides.items)) : [];
  return planBasis(
    {
      annualSpending: toNumber(plan.annualSpending),
      expectedReturn: toNumber(plan.expectedReturn),
      ssCutPercent: toNumber(plan.ssCutPercent),
      ssCutStartYear: plan.ssCutStartYear,
      people: people.map((p) => ({ ...p, healthcarePre65: toNumber(p.healthcarePre65) })),
      items: items.flatMap((row) => readItem(row) ?? []),
    },
    overrides,
  );
}

/**
 * Makes a scenario's changes the real plan. Switched-off items are deleted.
 * `shown` is `planBasis` of the plan the person confirmed the changes against.
 * `applied` is false only in the demo, which saves nothing.
 */
export async function applyScenarioAction(
  overrides: ScenarioOverrides,
  shown: PlanBasis,
): Promise<ActionResult<{ applied: boolean }>> {
  if (isDemoMode()) return { ok: true, data: { applied: false } };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const {
      overrides: parsed,
      applied: { people = {}, ...settings },
    } = parseOverrides(overrides);
    await checkOwnIds(householdId, parsed);

    const thisYear = Number((await userTodayISO()).slice(0, 4));
    const switchedOff = Object.entries(parsed.items ?? {})
      .filter(([, enabled]) => !enabled)
      .map(([id]) => id);

    try {
      await prisma.$transaction(
        async (tx) => {
          const saved = await tx.retirementPlan.findUnique({ where: { householdId } });
          if (!saved) throw new UserError("Save your plan settings before applying a scenario.");
          if (!isDeepStrictEqual(shown, await savedBasis(tx, householdId, saved, parsed))) {
            throw new UserError(PLAN_CHANGED);
          }
          const savedCut = { ssCutPercent: Number(saved.ssCutPercent), ssCutStartYear: saved.ssCutStartYear };
          const cut = {
            ssCutPercent: settings.ssCutPercent ?? savedCut.ssCutPercent,
            ssCutStartYear: settings.ssCutStartYear ?? savedCut.ssCutStartYear,
          };
          const cutProblem = cutYearProblem(cut, savedCut, thisYear);
          if (cutProblem) throw new UserError(cutProblem);
          for (const [id, data] of Object.entries(people)) {
            await tx.retirementPerson.update({ where: { id, householdId }, data });
          }
          await tx.retirementPlan.update({ where: { householdId }, data: settings });
          if (switchedOff.length > 0) {
            await tx.retirementItem.deleteMany({ where: { householdId, id: { in: switchedOff } } });
          }
        },
        // Fails the writes below if anyone changes those rows after they are read here.
        { isolationLevel: "RepeatableRead" },
      );
    } catch (e) {
      if (errorCode(e) === "P2034") throw new UserError(PLAN_CHANGED);
      throw e;
    }

    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.scenario.apply",
      entityType: "RetirementPlan",
      summary: switchedOff.length
        ? "Applied a scenario to the retirement plan and removed switched-off items"
        : "Applied a scenario to the retirement plan",
    });
    revalidatePath("/retirement");
    return { applied: true };
  });
}
