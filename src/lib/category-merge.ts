import type { Category, Prisma } from "@/generated/prisma/client";
import { toCents } from "@/lib/money";
import { replaceCategoryInRules } from "@/lib/rule-references";

/** Move every reference from `source` to `target` and delete `source`. */
export async function mergeCategory(
  tx: Prisma.TransactionClient,
  householdId: string,
  source: Category,
  target: Category,
): Promise<void> {
  const from = { categoryId: source.id };
  const to = { categoryId: target.id };

  await combineSplits(tx, householdId, source.id, target.id);
  await tx.transaction.updateMany({ where: { householdId, ...from }, data: to });
  await tx.recurringRuleVersion.updateMany({ where: { rule: { householdId }, ...from }, data: to });
  await combineBudgets(tx, householdId, source.id, target.id);
  await replaceCategoryInRules(tx, householdId, source.id, target.id);
  // So undoing a rule run restores the merged category, not a deleted one.
  const run = { run: { householdId } };
  await tx.ruleRunChange.updateMany({ where: { ...run, prevCategoryId: source.id }, data: { prevCategoryId: target.id } });
  await tx.ruleRunChange.updateMany({ where: { ...run, newCategoryId: source.id }, data: { newCategoryId: target.id } });
  await replaceInSavedFilters(tx, householdId, source.id, target.id);

  // The target may sit under the source; it takes the source's place.
  if (target.parentId === source.id) {
    await tx.category.update({ where: { id: target.id }, data: { parentId: source.parentId } });
  }
  await tx.category.updateMany({
    where: { householdId, parentId: source.id, id: { not: target.id } },
    data: { parentId: target.id },
  });
  await tx.category.update({
    where: { id: target.id },
    data: { aliases: [...new Set([...target.aliases, source.name, ...source.aliases])] },
  });
  await tx.category.delete({ where: { id: source.id } });
}

/** A split lists each category once, so parts that now share one are added up. */
async function combineSplits(tx: Prisma.TransactionClient, householdId: string, sourceId: string, targetId: string) {
  const both = await tx.transaction.findMany({
    where: {
      householdId,
      AND: [{ splits: { some: { categoryId: sourceId } } }, { splits: { some: { categoryId: targetId } } }],
    },
    select: { id: true, splits: true },
  });
  for (const { id, splits } of both) {
    const shared = splits.filter((s) => s.categoryId === sourceId || s.categoryId === targetId);
    if (shared.length === splits.length) {
      await tx.transactionSplit.deleteMany({ where: { transactionId: id } });
      await tx.transaction.update({ where: { id }, data: { categoryId: targetId } });
      continue;
    }
    const [keep, ...rest] = shared;
    const cents = shared.reduce((sum, s) => sum + toCents(s.amount), 0);
    await tx.transactionSplit.deleteMany({ where: { id: { in: rest.map((s) => s.id) } } });
    await tx.transactionSplit.update({ where: { id: keep.id }, data: { categoryId: targetId, amount: cents / 100 } });
  }
  await tx.transactionSplit.updateMany({
    where: { transaction: { householdId }, categoryId: sourceId },
    data: { categoryId: targetId },
  });
}

/** A month has one budget per category, so where both had one the limits add up. */
async function combineBudgets(tx: Prisma.TransactionClient, householdId: string, sourceId: string, targetId: string) {
  const [moving, existing] = await Promise.all(
    [sourceId, targetId].map((categoryId) => tx.budget.findMany({ where: { householdId, categoryId } })),
  );
  const byMonth = new Map(existing.map((b) => [b.month.getTime(), b]));
  for (const b of moving) {
    const other = byMonth.get(b.month.getTime());
    if (!other) {
      await tx.budget.update({ where: { id: b.id }, data: { categoryId: targetId } });
      continue;
    }
    await tx.budget.update({
      where: { id: other.id },
      data: { limit: { increment: b.limit }, rollover: other.rollover || b.rollover },
    });
    await tx.budget.delete({ where: { id: b.id } });
  }
}

async function replaceInSavedFilters(
  tx: Prisma.TransactionClient,
  householdId: string,
  sourceId: string,
  targetId: string,
) {
  const rows = await tx.savedFilter.findMany({ where: { user: { membership: { householdId } } } });
  for (const { id, filter } of rows) {
    const { cats } = filter as { cats?: string[] };
    if (!cats?.includes(sourceId)) continue;
    const next = [...new Set(cats.map((c) => (c === sourceId ? targetId : c)))];
    await tx.savedFilter.update({
      where: { id },
      data: { filter: { ...(filter as Prisma.JsonObject), cats: next } },
    });
  }
}
