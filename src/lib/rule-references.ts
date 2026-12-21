// Rules hold category ids inside JSON, out of the database's sight, so deleting
// or merging a category has to rewrite them here.

import type { Prisma } from "@/generated/prisma/client";
import type { RuleAction } from "@/lib/rules";

/** Point `actions` at `targetId` in place of `sourceId`, or drop them when null. */
export function replaceCategory(actions: RuleAction[], sourceId: string, targetId: string | null): RuleAction[] {
  return actions.flatMap((a): RuleAction[] => {
    if (a.type === "setCategory" && a.categoryId === sourceId) {
      return targetId ? [{ ...a, categoryId: targetId }] : [];
    }
    if (a.type === "split" && a.parts.some((p) => p.categoryId === sourceId)) {
      if (!targetId) return [];
      // Both categories may already be parts of the split.
      const ratios = new Map<string, number>();
      for (const p of a.parts) {
        const id = p.categoryId === sourceId ? targetId : p.categoryId;
        ratios.set(id, (ratios.get(id) ?? 0) + p.ratio);
      }
      if (ratios.size === 1) return [{ type: "setCategory", categoryId: targetId }];
      return [{ ...a, parts: [...ratios].map(([categoryId, ratio]) => ({ categoryId, ratio })) }];
    }
    return [a];
  });
}

export async function replaceCategoryInRules(
  tx: Prisma.TransactionClient,
  householdId: string,
  sourceId: string,
  targetId: string | null,
): Promise<void> {
  for (const rule of await tx.rule.findMany({ where: { householdId } })) {
    const actions = rule.actions as unknown as RuleAction[];
    const next = replaceCategory(actions, sourceId, targetId);
    if (JSON.stringify(next) === JSON.stringify(actions)) continue;
    await tx.rule.update({
      where: { id: rule.id },
      data: {
        actions: next as unknown as Prisma.InputJsonValue,
        // Nothing left for it to do.
        ...(next.length === 0 ? { enabled: false } : {}),
      },
    });
  }
}
