"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { toCents } from "@/lib/money";
import { matchTransfers } from "@/lib/plaid-sync";
import {
  evaluateRules,
  splitByRatio,
  withLiveReferences,
  type RuleAction,
  type RuleCondition,
  type RuleLike,
  type TxnFacts,
} from "@/lib/rules";

// ── Validation ────────────────────────────────────────────────────────────────

const conditionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("descriptionContains"), value: z.string().trim().min(1).max(80) }),
  z.object({
    type: z.literal("amountRange"),
    min: z.coerce.number().nonnegative().optional(),
    max: z.coerce.number().nonnegative().optional(),
  }),
  z.object({ type: z.literal("account"), accountId: z.string().min(1) }),
  z.object({ type: z.literal("type"), txnType: z.enum(["INCOME", "EXPENSE"]) }),
]);

const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("setCategory"), categoryId: z.string().min(1) }),
  z.object({ type: z.literal("rewriteDescription"), to: z.string().trim().min(1).max(120) }),
  z.object({ type: z.literal("markTransfer") }),
  z.object({
    type: z.literal("split"),
    parts: z
      .array(z.object({ categoryId: z.string().min(1), ratio: z.coerce.number().positive() }))
      .min(2, "A split needs at least two parts")
      .max(20),
  }),
  z.object({ type: z.literal("addTag"), tagId: z.string().min(1) }),
]);

const ruleSchema = z.object({
  name: z.string().trim().max(80).optional().nullable(),
  enabled: z.boolean().default(true),
  conditions: z.array(conditionSchema).min(1, "Add at least one condition").max(8),
  actions: z.array(actionSchema).min(1, "Add at least one action").max(8),
});

export type RuleInput = z.input<typeof ruleSchema>;

// Validate that every category/account referenced by the rule belongs to the
// user, so a rule can't smuggle in another user's ids via the JSON payload.
async function assertReferencesOwned(
  householdId: string,
  conditions: RuleCondition[],
  actions: RuleAction[],
): Promise<void> {
  const categoryIds = new Set<string>();
  const accountIds = new Set<string>();
  const tagIds = new Set<string>();
  for (const c of conditions) if (c.type === "account") accountIds.add(c.accountId);
  for (const a of actions) {
    if (a.type === "setCategory") categoryIds.add(a.categoryId);
    if (a.type === "split") for (const p of a.parts) categoryIds.add(p.categoryId);
    if (a.type === "addTag") tagIds.add(a.tagId);
  }

  if (categoryIds.size > 0) {
    const found = await prisma.category.count({ where: { householdId, id: { in: [...categoryIds] } } });
    if (found !== categoryIds.size) throw new UserError("Category not found");
  }
  if (accountIds.size > 0) {
    const found = await prisma.financialAccount.count({ where: { householdId, id: { in: [...accountIds] } } });
    if (found !== accountIds.size) throw new UserError("Account not found");
  }
  if (tagIds.size > 0) {
    const found = await prisma.tag.count({ where: { householdId, id: { in: [...tagIds] } } });
    if (found !== tagIds.size) throw new UserError("Tag not found");
  }
}

// ── CRUD ───────────────────────────────────────────────────────────────────────

export async function createRuleAction(input: RuleInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RULES");
    const data = ruleSchema.parse(input);
    await assertReferencesOwned(householdId, data.conditions, data.actions);
    const last = await prisma.rule.findFirst({ where: { householdId }, orderBy: { priority: "desc" } });
    const created = await prisma.rule.create({
      data: {
        householdId,
        name: data.name ?? null,
        enabled: data.enabled,
        priority: (last?.priority ?? -1) + 1,
        conditions: data.conditions,
        actions: data.actions,
      },
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "rule.create",
      entityType: "Rule",
      entityId: created.id,
      summary: created.name ?? "Untitled rule",
    });
    revalidatePath("/categories");
  });
}

export async function updateRuleAction(id: string, input: RuleInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_RULES");
    const data = ruleSchema.parse(input);
    const existing = await prisma.rule.findFirst({ where: { id, householdId } });
    if (!existing) throw new UserError("Rule not found");
    await assertReferencesOwned(householdId, data.conditions, data.actions);
    await prisma.rule.update({
      where: { id },
      data: {
        name: data.name ?? null,
        enabled: data.enabled,
        conditions: data.conditions,
        actions: data.actions,
      },
    });
    revalidatePath("/categories");
  });
}

export async function deleteRuleAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_RULES");
    const rule = await prisma.rule.findFirst({ where: { id, householdId } });
    if (!rule) throw new UserError("Rule not found");
    await prisma.rule.delete({ where: { id } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "rule.delete",
      entityType: "Rule",
      entityId: id,
      summary: rule.name ?? "Untitled rule",
    });
    revalidatePath("/categories");
  });
}

export async function setRuleEnabledAction(id: string, enabled: boolean): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_RULES");
    const { count } = await prisma.rule.updateMany({ where: { id, householdId }, data: { enabled } });
    if (count === 0) throw new UserError("Rule not found");
    revalidatePath("/categories");
  });
}

/** Set priority from the given order (first id = priority 0). */
export async function reorderRulesAction(ids: string[]): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_RULES");
    const owned = await prisma.rule.findMany({ where: { householdId }, select: { id: true } });
    const ownedIds = new Set(owned.map((r) => r.id));
    if (ids.length !== ownedIds.size || !ids.every((id) => ownedIds.has(id))) {
      // A mismatch means the caller's rule list is stale - another client added or
      // deleted a rule. Revalidate so the caller's refresh gets the real list back
      // instead of its own cached copy, which would leave it stuck on stale rows.
      revalidatePath("/categories");
      throw new UserError("Reorder must include every rule exactly once.");
    }
    await prisma.$transaction(
      ids.map((id, i) => prisma.rule.update({ where: { id }, data: { priority: i } })),
    );
    revalidatePath("/categories");
  });
}
