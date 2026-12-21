"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { isoDay, parseISODay } from "@/lib/dates";
import { formatUSD, fromCents, toNumber } from "@/lib/money";
import { remaining } from "@/lib/reconcile";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date");

const finishSchema = z.object({
  accountId: z.string().min(1),
  /** Both only count for an account's first statement; later ones follow on. */
  startDate: day,
  openingBalance: z.number().finite(),
  statementDate: day,
  closingBalance: z.number().finite(),
  transactionIds: z.array(z.string().min(1)).max(5000),
});

function revalidate() {
  revalidatePath("/accounts/reconcile");
  revalidatePath("/transactions");
}

/** Record a statement whose balance the given transactions explain exactly. */
export async function finishReconciliationAction(input: z.input<typeof finishSchema>): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("EDIT_TRANSACTIONS");
    const data = finishSchema.parse(input);
    const account = await prisma.financialAccount.findFirst({ where: { id: data.accountId, householdId } });
    if (!account) throw new UserError("Account not found");
    const ids = [...new Set(data.transactionIds)];
    const statementDate = parseISODay(data.statementDate);

    const id = await prisma.$transaction(async (tx) => {
      const last = await tx.reconciliation.findFirst({
        where: { accountId: account.id },
        orderBy: { statementDate: "desc" },
      });
      if (last && last.statementDate >= statementDate) {
        throw new UserError(`Pick a statement that ends after ${isoDay(last.statementDate)}, the last one you did`);
      }
      const startDate = last?.startDate ?? parseISODay(data.startDate);
      if (startDate > statementDate) throw new UserError("The statement ends before it starts");
      const opening = last ? toNumber(last.closingBalance) : data.openingBalance;

      const rows = await tx.transaction.findMany({
        where: {
          id: { in: ids },
          householdId,
          accountId: account.id,
          deletedAt: null,
          reconciliationId: null,
          date: { gte: startDate, lte: statementDate },
        },
        select: { id: true, type: true, amount: true },
      });
      if (rows.length !== ids.length) {
        throw new UserError("Some of those transactions changed. Refresh the page and check them again.");
      }
      const difference = remaining(
        { opening, closing: data.closingBalance, isAsset: account.isAsset },
        rows.map((r) => ({ ...r, amount: toNumber(r.amount) })),
      );
      if (difference !== 0) throw new UserError(`Still off by ${formatUSD(fromCents(Math.abs(difference)))}`);

      const created = await tx.reconciliation.create({
        data: {
          householdId,
          accountId: account.id,
          startDate,
          statementDate,
          openingBalance: opening,
          closingBalance: data.closingBalance,
          transactions: { connect: ids.map((txnId) => ({ id: txnId })) },
        },
      });
      return created.id;
    }, { timeout: 30_000 });

    await recordAudit({
      householdId,
      actorId: userId,
      action: "account.reconcile",
      entityType: "Reconciliation",
      entityId: id,
      summary: `${account.name} to ${data.statementDate}, ${formatUSD(data.closingBalance)}`,
    });
    revalidate();
  });
}

/** Reopen an account's latest statement. Earlier ones are what it builds on. */
export async function undoReconciliationAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("EDIT_TRANSACTIONS");
    const statement = await prisma.reconciliation.findFirst({
      where: { id, householdId },
      include: { account: { select: { name: true } } },
    });
    if (!statement) throw new UserError("Statement not found");
    const later = await prisma.reconciliation.count({
      where: { accountId: statement.accountId, statementDate: { gt: statement.statementDate } },
    });
    if (later > 0) throw new UserError("Undo the later statements first");
    await prisma.reconciliation.delete({ where: { id } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "account.reconcile.undo",
      entityType: "Reconciliation",
      entityId: id,
      summary: `${statement.account.name} to ${isoDay(statement.statementDate)}`,
    });
    revalidate();
  });
}
