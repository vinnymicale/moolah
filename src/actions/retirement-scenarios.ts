"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { recordAudit } from "@/lib/audit";
import { isDemoMode } from "@/lib/demo-guard";
import { requireCapability } from "@/lib/household";
import { prisma } from "@/lib/prisma";
import { personSchema, planSettingsSchema } from "@/lib/retirement-plan/inputs";
import { overridesSchema, type ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { userTodayISO } from "@/lib/user-tz";

const MAX_SCENARIOS = 20;
const NAME_TAKEN = "You already have a scenario with that name.";

// Applying writes into the plan, so each value has to pass the rule its form field has,
// and saving checks the same so every saved scenario can be applied.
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
    if (found.length !== personIds.length) throw new UserError("Person not found");
  }
  const itemIds = Object.keys(overrides.items ?? {});
  if (itemIds.length > 0) {
    const found = await prisma.retirementItem.findMany({
      where: { householdId, id: { in: itemIds } },
      select: { id: true },
    });
    if (found.length !== itemIds.length) throw new UserError("Item not found");
  }
}

async function findScenario(householdId: string, id: string) {
  const scenario = await prisma.retirementScenario.findFirst({ where: { id, householdId } });
  if (!scenario) throw new UserError("Scenario not found");
  return scenario;
}

/** Creates a scenario when `id` is null, otherwise replaces that one. */
export async function saveScenarioAction(
  id: string | null,
  input: { name: string; overrides: ScenarioOverrides },
): Promise<ActionResult<{ id: string }>> {
  if (isDemoMode()) return { ok: true, data: { id: id ?? "demo" } };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const name = personSchema.shape.name.parse(input.name);
    const { overrides } = parseOverrides(input.overrides);
    await checkOwnIds(householdId, overrides);
    if (id) await findScenario(householdId, id);
    else if ((await prisma.retirementScenario.count({ where: { householdId } })) >= MAX_SCENARIOS) {
      throw new UserError(`You can save up to ${MAX_SCENARIOS} scenarios. Delete one first.`);
    }
    const namesake = await prisma.retirementScenario.findFirst({
      where: { householdId, name, ...(id ? { id: { not: id } } : {}) },
      select: { id: true },
    });
    if (namesake) throw new UserError(NAME_TAKEN);

    let scenarioId = id;
    try {
      if (scenarioId) {
        await prisma.retirementScenario.update({
          where: { id: scenarioId, householdId },
          data: { name, overrides },
        });
      } else {
        const created = await prisma.retirementScenario.create({
          data: { householdId, createdById: userId, name, overrides },
        });
        scenarioId = created.id;
      }
    } catch (e) {
      // Someone else took the name between the check above and the write.
      if ((e as { code?: string }).code === "P2002") throw new UserError(NAME_TAKEN);
      throw e;
    }
    await recordAudit({
      householdId,
      actorId: userId,
      action: "retirement.scenario.save",
      entityType: "RetirementScenario",
      entityId: scenarioId,
      // Names often hold amounts, so they stay out of the log.
      summary: "Saved a retirement scenario",
    });
    revalidatePath("/retirement");
    return { id: scenarioId };
  });
}

export async function deleteScenarioAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    await findScenario(householdId, id);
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

/** Makes a scenario's changes the real plan. Switched-off items are deleted. */
export async function applyScenarioAction(overrides: ScenarioOverrides): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RETIREMENT");
    const {
      overrides: parsed,
      applied: { people = {}, ...settings },
    } = parseOverrides(overrides);
    await checkOwnIds(householdId, parsed);

    const changesCut =
      settings.ssCutPercent !== undefined || settings.ssCutStartYear !== undefined;
    const thisYear = Number((await userTodayISO()).slice(0, 4));
    const switchedOff = Object.entries(parsed.items ?? {})
      .filter(([, enabled]) => !enabled)
      .map(([id]) => id);

    await prisma.$transaction(async (tx) => {
      const saved = await tx.retirementPlan.findUnique({ where: { householdId } });
      if (!saved) throw new UserError("Save your plan settings before applying a scenario.");
      const cutPercent = settings.ssCutPercent ?? Number(saved.ssCutPercent);
      const cutStartYear = settings.ssCutStartYear ?? saved.ssCutStartYear;
      if (changesCut && cutPercent > 0 && cutStartYear < thisYear) {
        throw new UserError("The Social Security cut can't start before this year.");
      }
      for (const [id, data] of Object.entries(people)) {
        await tx.retirementPerson.update({ where: { id, householdId }, data });
      }
      await tx.retirementPlan.update({ where: { householdId }, data: settings });
      if (switchedOff.length > 0) {
        await tx.retirementItem.deleteMany({ where: { householdId, id: { in: switchedOff } } });
      }
    });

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
  });
}
