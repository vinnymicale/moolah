import { prisma } from "@/lib/prisma";
import { isoDay } from "@/lib/dates";
import { fromCents, toNumber } from "@/lib/money";
import { remaining, type ReconcileTxn } from "@/lib/reconcile";

export interface OpenTransactionDTO extends ReconcileTxn {
  date: string;
  description: string;
}

export interface ReconciliationDTO {
  id: string;
  statementDate: string;
  closingBalance: number;
  count: number;
  /**
   * How far the statement's transactions have drifted from it since, in dollars
   * either way. Zero unless one was edited or deleted.
   */
  offBy: number;
}

export interface ReconcileViewDTO {
  accountId: string;
  isAsset: boolean;
  /** Where the next statement picks up, or null when none has been done yet. */
  previous: { statementDate: string; closingBalance: number; startDate: string } | null;
  /** Not yet on a statement, oldest first. */
  open: OpenTransactionDTO[];
  history: ReconciliationDTO[];
}

export async function getReconciliation(householdId: string, accountId: string): Promise<ReconcileViewDTO | null> {
  const account = await prisma.financialAccount.findFirst({
    where: { id: accountId, householdId },
    select: { isAsset: true },
  });
  if (!account) return null;
  const { isAsset } = account;

  const statements = await prisma.reconciliation.findMany({
    where: { accountId, householdId },
    orderBy: { statementDate: "desc" },
    include: { transactions: { where: { deletedAt: null }, select: { id: true, type: true, amount: true } } },
  });
  const latest = statements[0];
  const rows = await prisma.transaction.findMany({
    where: {
      householdId,
      accountId,
      deletedAt: null,
      // A statement never lists a charge that is still pending.
      cleared: true,
      reconciliationId: null,
      // What came before the first statement is part of its opening balance.
      ...(latest ? { date: { gte: latest.startDate } } : {}),
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
    select: { id: true, type: true, amount: true, date: true, description: true },
  });

  return {
    accountId,
    isAsset,
    previous: latest
      ? {
          statementDate: isoDay(latest.statementDate),
          closingBalance: toNumber(latest.closingBalance),
          startDate: isoDay(latest.startDate),
        }
      : null,
    open: rows.map((t) => ({ ...t, amount: toNumber(t.amount), date: isoDay(t.date) })),
    history: statements.map((s) => {
      const statement = { opening: toNumber(s.openingBalance), closing: toNumber(s.closingBalance), isAsset };
      const txns = s.transactions.map((t) => ({ ...t, amount: toNumber(t.amount) }));
      return {
        id: s.id,
        statementDate: isoDay(s.statementDate),
        closingBalance: statement.closing,
        count: txns.length,
        offBy: fromCents(Math.abs(remaining(statement, txns))),
      };
    }),
  };
}
