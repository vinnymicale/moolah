import { prisma } from "@/lib/prisma";
import { addUTCDays, addUTCMonths, isoDay, parseISODay, startOfUTCMonth } from "@/lib/dates";
import { categoryParts } from "@/lib/splits";
import { defaultIncluded } from "@/lib/retirement-plan/account-kinds";
import type { SpendingTxn } from "@/lib/retirement-plan/spending";
import { rowToSplittable } from "./shared";

// suggestSpending counts 12 months, but also pairs a refund with the charge it
// cancels, which can be older than that.
const LOOKBACK_MONTHS = 24;

/** What the household spent up to today, oldest first, one entry per category part. */
export async function loadSpendingTxns(householdId: string, todayISO: string): Promise<SpendingTxn[]> {
  const today = parseISODay(todayISO);
  const rows = await prisma.transaction.findMany({
    where: {
      householdId,
      deletedAt: null,
      // Also drops card payment credits, which are INCOME on the card.
      type: "EXPENSE",
      isTransfer: false,
      contribution: { is: null },
      date: { gte: addUTCMonths(startOfUTCMonth(today), -LOOKBACK_MONTHS), lt: addUTCDays(today, 1) },
    },
    orderBy: [{ date: "asc" }, { id: "asc" }],
    select: {
      date: true,
      amount: true,
      description: true,
      categoryId: true,
      category: { select: { name: true } },
      recurringRuleId: true,
      splits: { select: { categoryId: true, amount: true, category: { select: { name: true } } } },
      account: { select: { type: true, retirementSettings: { select: { included: true } } } },
    },
  });

  return rows
    // Fees and purchases there come out of the balance the plan already counts.
    .filter(({ account }) => !account || !(account.retirementSettings?.included ?? defaultIncluded(account.type)))
    .flatMap((row) => {
      const names = new Map([row, ...row.splits].map((part) => [part.categoryId, part.category?.name]));
      return categoryParts(rowToSplittable(row)).map((part) => ({
        date: isoDay(row.date),
        amount: part.amount,
        description: row.description,
        categoryId: part.categoryId,
        categoryName: names.get(part.categoryId) ?? "Uncategorized",
        recurring: row.recurringRuleId !== null,
      }));
    });
}
