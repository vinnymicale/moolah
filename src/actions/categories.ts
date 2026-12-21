"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { mergeCategory } from "@/lib/category-merge";
import { assertOwned } from "@/lib/ownership";
import { recordAudit } from "@/lib/audit";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { replaceCategoryInRules } from "@/lib/rule-references";
import { CategoryKind } from "@/generated/prisma/enums";

const categorySchema = z.object({
  name: z.string().min(1, "Name is required").max(60),
  kind: z.enum(CategoryKind),
  color: z.string().max(20).optional(),
  icon: z.string().max(40).optional(),
  parentId: z.string().optional().nullable(),
});

export type CategoryInput = z.input<typeof categorySchema>;

async function assertParent(householdId: string, data: z.infer<typeof categorySchema>, id?: string) {
  if (!data.parentId) return;
  if (data.parentId === id) throw new UserError("A category can't be its own parent");
  await assertOwned(householdId, { categoryId: data.parentId, type: data.kind });
}

export async function createCategoryAction(input: CategoryInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_CATEGORIES");
    const data = categorySchema.parse(input);
    await assertParent(householdId, data);
    const created = await prisma.category.create({
      data: {
        householdId,
        name: data.name,
        kind: data.kind,
        color: data.color || "#64748b",
        icon: data.icon || "tag",
        parentId: data.parentId || null,
      },
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "category.create",
      entityType: "Category",
      entityId: created.id,
      summary: created.name,
    });
    revalidatePath("/categories");
  });
}

export async function updateCategoryAction(id: string, input: CategoryInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_CATEGORIES");
    const existing = await prisma.category.findFirst({ where: { id, householdId } });
    if (!existing) throw new UserError("Category not found");
    const data = categorySchema.parse(input);
    await assertParent(householdId, data, id);
    await prisma.category.update({
      where: { id },
      data: {
        name: data.name,
        kind: data.kind,
        color: data.color || "#64748b",
        icon: data.icon || "tag",
        parentId: data.parentId || null,
      },
    });
    revalidatePath("/categories");
  });
}

export async function deleteCategoryAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_CATEGORIES");
    const existing = await prisma.category.findFirst({ where: { id, householdId } });
    if (!existing) throw new UserError("Category not found");
    await prisma.$transaction(async (tx) => {
      await replaceCategoryInRules(tx, householdId, id, null);
      await tx.category.delete({ where: { id } });
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "category.delete",
      entityType: "Category",
      entityId: id,
      summary: existing.name,
    });
    revalidatePath("/categories");
    revalidatePath("/transactions");
  });
}

/**
 * Move everything in one category to another, then delete it. Its name is kept
 * as an alias, so imports that would have used it file under the target.
 */
export async function mergeCategoriesAction(sourceId: string, targetId: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("MANAGE_CATEGORIES");
    if (sourceId === targetId) throw new UserError("Pick two different categories");
    const [source, target] = await Promise.all(
      [sourceId, targetId].map((id) => prisma.category.findFirst({ where: { id, householdId } })),
    );
    if (!source || !target) throw new UserError("Category not found");
    if (source.kind !== target.kind) {
      throw new UserError("An income category can't be merged with an expense category");
    }
    await prisma.$transaction((tx) => mergeCategory(tx, householdId, source, target), {
      timeout: 60_000,
      maxWait: 10_000,
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "category.merge",
      entityType: "Category",
      entityId: targetId,
      summary: `${source.name} into ${target.name}`,
    });
    for (const path of ["/categories", "/transactions", "/budgets", "/recurring", "/"]) revalidatePath(path);
  });
}
