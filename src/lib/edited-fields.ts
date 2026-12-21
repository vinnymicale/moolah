// Which fields of a bank transaction someone changed by hand. Sync leaves those
// alone instead of putting the bank's version back.

import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/money";

export type EditableField = "description" | "date" | "categoryId" | "isTransfer" | "recurringRuleId" | "tags";

/** Writes that add `field` to each bank transaction's list, for a $transaction. */
export function markEdited(householdId: string, ids: string[], field: EditableField) {
  return [
    prisma.transaction.updateMany({
      where: {
        householdId,
        id: { in: ids },
        plaidTransactionId: { not: null },
        NOT: { editedFields: { has: field } },
      },
      data: { editedFields: { push: field } },
    }),
  ];
}

interface Comparable {
  description: string;
  date: Date;
  categoryId: string | null;
  tagIds: string[];
  splits: { categoryId: string | null; amount: unknown }[];
}

const splitKey = (splits: Comparable["splits"]) =>
  splits.map((s) => `${s.categoryId}|${toCents(s.amount as number)}`).sort().join();

/** The fields that differ between a transaction and the version being saved. */
export function changedFields(before: Comparable, after: Comparable): EditableField[] {
  const changed: EditableField[] = [];
  if (before.description !== after.description) changed.push("description");
  if (before.date.getTime() !== after.date.getTime()) changed.push("date");
  if (before.categoryId !== after.categoryId || splitKey(before.splits) !== splitKey(after.splits)) {
    changed.push("categoryId");
  }
  if ([...before.tagIds].sort().join() !== [...after.tagIds].sort().join()) changed.push("tags");
  return changed;
}
