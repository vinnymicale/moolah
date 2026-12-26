import { prisma } from "@/lib/prisma";
import { addUTCDays, addUTCMonths, isoDay, parseISODay, startOfUTCMonth } from "@/lib/dates";
import { toCents } from "@/lib/money";
import { categoryParts } from "@/lib/splits";
import { findTransferPairs } from "@/lib/transfer-match";
import type { SpendingTxn } from "@/lib/retirement-plan/spending";
import type { AccountType } from "@/generated/prisma/enums";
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
      // Card credits are only here to find the payments they belong to.
      OR: [{ type: "EXPENSE" }, { type: "INCOME", account: { type: "CREDIT_CARD" } }],
      isTransfer: false,
      contribution: { is: null },
      date: { gte: addUTCMonths(startOfUTCMonth(today), -LOOKBACK_MONTHS), lt: addUTCDays(today, 1) },
    },
    orderBy: [{ date: "asc" }, { id: "asc" }],
    select: {
      id: true,
      type: true,
      accountId: true,
      isTransfer: true,
      transferPeerId: true,
      editedFields: true,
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

  // Sync only pairs the last 90 days, so older and imported card payments are
  // still plain expenses, on top of the card's own charges.
  const cards = new Set(rows.filter((r) => r.account?.type === "CREDIT_CARD").map((r) => r.accountId));
  const pairs = findTransferPairs(
    rows
      // A pair someone took apart stays apart.
      .filter((r) => !r.editedFields.includes("isTransfer"))
      .map((r) => ({ ...r, amountCents: toCents(r.amount), dateISO: isoDay(r.date) })),
    (accountId) => cards.has(accountId),
  );
  const cardPayments = new Set(pairs.map((p) => p.expenseId));

  return rows
    .filter((r) => r.type === "EXPENSE" && !cardPayments.has(r.id) && !isPlanInvestment(r.account))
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

/** Fees and purchases in these come out of a balance the plan already counts. */
function isPlanInvestment(account: { type: AccountType; retirementSettings: { included: boolean } | null } | null): boolean {
  if (account?.type !== "RETIREMENT" && account?.type !== "INVESTMENT") return false;
  return account.retirementSettings?.included ?? true;
}
