"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getDeletedTransactions, getMatchingTransactionIds, type DeletedTransactionDTO } from "@/lib/queries";
import { userTodayISO } from "@/lib/user-tz";
import { resolveTransactionsRange } from "@/app/(app)/transactions/resolve-range";
import { BULK_ID_LIMIT, parseTransactionFilters } from "@/app/(app)/transactions/transactions-utils";
import {
  scanDuplicateTransactions,
  removeDuplicateTransactions,
  ignoreDuplicateGroup,
  type DedupScan,
} from "@/lib/dedup-transactions";
import { checkCapability, requireCapability } from "@/lib/household";
import { isRefund } from "@/lib/refunds";
import { assertOwned } from "@/lib/ownership";
import { recordAudit } from "@/lib/audit";
import { formatUSD } from "@/lib/money";
import { flattenAsOf, versionsInclude } from "@/lib/recurring-versions";
import { parseISODay } from "@/lib/dates";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { normalizeSplits } from "@/lib/normalize-splits";
import { resolveTagIds } from "@/lib/tags";
import { changedFields, markEdited } from "@/lib/edited-fields";
import { TxnType, Frequency } from "@/generated/prisma/enums";

const recurringSchema = z.object({
  frequency: z.enum(Frequency),
  interval: z.coerce.number().int().min(1).max(366).default(1),
  dayOfMonth: z.coerce.number().int().min(1).max(31).optional().nullable(),
  weekday: z.coerce.number().int().min(0).max(6).optional().nullable(),
  endDate: z.string().optional().nullable(),
});

const splitSchema = z.object({
  categoryId: z.string().optional().nullable(),
  amount: z.coerce.number().positive("Split amount must be greater than zero"),
});

const txnSchema = z.object({
  type: z.enum(TxnType),
  amount: z.coerce.number().positive("Amount must be greater than zero"),
  // Money back on an earlier purchase. Goes with type EXPENSE.
  refund: z.boolean().optional().default(false),
  date: z.string().min(1),
  description: z.string().min(1, "Description is required").max(120),
  note: z.string().max(500).optional().nullable(),
  accountId: z.string().optional().nullable(),
  categoryId: z.string().optional().nullable(),
  cleared: z.boolean().optional().default(true),
  recurring: recurringSchema.optional().nullable(),
  // Optional category splits. When present (2+ parts summing to amount), the
  // transaction's own categoryId is cleared and these carry the attribution.
  splits: z.array(splitSchema).max(50).optional().nullable(),
  // Raw max 80 so normalizeTagName produces the user-facing 40-char error,
  // not a raw Zod one.
  tags: z.array(z.string().max(80)).max(20).optional().nullable(),
});

export type TransactionInput = z.input<typeof txnSchema>;

/** The amounts as stored: a refund's are negative. */
function signedAmounts<S extends { amount: number }>(data: z.infer<typeof txnSchema>, splits: S[]) {
  if (!data.refund) return { amount: data.amount, splits };
  if (data.type !== "EXPENSE") throw new UserError("Only an expense can be refunded");
  if (data.recurring) throw new UserError("A refund can't repeat");
  return { amount: -data.amount, splits: splits.map((x) => ({ ...x, amount: -x.amount })) };
}

export async function createTransactionAction(
  input: TransactionInput,
): Promise<ActionResult & { id?: string }> {
  if (isDemoMode()) return { ok: true };
  let createdId: string | undefined;
  const res = await run(async () => {
    const ctx = await requireCapability("EDIT_TRANSACTIONS");
    const { householdId, userId } = ctx;
    const data = txnSchema.parse(input);
    if (data.recurring) checkCapability(ctx, "MANAGE_RECURRING");
    await assertOwned(householdId, data);
    const { amount, splits } = signedAmounts(
      data,
      await normalizeSplits(householdId, data.type, data.amount, data.splits),
    );
    const tagIds = data.tags?.length ? await resolveTagIds(householdId, data.tags) : [];

    await prisma.$transaction(async (tx) => {
      let recurringRuleId: string | undefined;
      if (data.recurring) {
        const rule = await tx.recurringRule.create({
          data: {
            householdId,
            description: data.description,
            versions: {
              create: [{
                effectiveFrom: parseISODay(data.date),
                accountId: data.accountId || null,
                categoryId: data.categoryId || null,
                type: data.type,
                amount: data.amount,
                note: data.note || null,
                frequency: data.recurring.frequency,
                interval: data.recurring.interval ?? 1,
                dayOfMonth: data.recurring.dayOfMonth ?? null,
                weekday: data.recurring.weekday ?? null,
                startDate: parseISODay(data.date),
                endDate: data.recurring.endDate ? parseISODay(data.recurring.endDate) : null,
              }],
            },
          },
        });
        recurringRuleId = rule.id;
      }

      const created = await tx.transaction.create({
        data: {
          householdId,
          accountId: data.accountId || null,
          // When split, the parent carries no single category.
          categoryId: splits.length > 0 ? null : data.categoryId || null,
          type: data.type,
          amount,
          date: parseISODay(data.date),
          description: data.description,
          note: data.note || null,
          cleared: data.cleared ?? true,
          recurringRuleId,
          ...(splits.length > 0
            ? { splits: { create: splits.map((s) => ({ categoryId: s.categoryId, amount: s.amount })) } }
            : {}),
          ...(tagIds.length > 0 ? { tags: { connect: tagIds.map((id) => ({ id })) } } : {}),
        },
      });
      createdId = created.id;
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "transaction.create",
      entityType: "Transaction",
      entityId: createdId,
      summary: `${data.description} ${formatUSD(data.amount)}`,
    });
    revalidateAll();
  });
  return res.ok ? { ...res, id: createdId } : res;
}

export async function updateTransactionAction(id: string, input: TransactionInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("EDIT_TRANSACTIONS");
    const existing = await prisma.transaction.findFirst({
      where: { id, householdId },
      include: { splits: true, tags: { select: { id: true } } },
    });
    if (!existing) throw new UserError("Transaction not found");
    const data = txnSchema.parse(input);
    await assertOwned(householdId, data);
    const { amount, splits } = signedAmounts(
      data,
      await normalizeSplits(householdId, data.type, data.amount, data.splits),
    );
    const tagIds = data.tags != null ? await resolveTagIds(householdId, data.tags) : null;
    const next = {
      description: data.description,
      date: parseISODay(data.date),
      categoryId: splits.length > 0 ? null : data.categoryId || null,
    };
    const editedFields = [...existing.editedFields];
    if (existing.plaidTransactionId) {
      const oldTagIds = existing.tags.map((t) => t.id);
      const changed = changedFields(
        { ...existing, tagIds: oldTagIds },
        { ...next, splits, tagIds: tagIds ?? oldTagIds },
      );
      editedFields.push(...changed.filter((f) => !editedFields.includes(f)));
    }

    await prisma.$transaction(async (tx) => {
      // Replace any existing splits wholesale; the new set is authoritative.
      await tx.transactionSplit.deleteMany({ where: { transactionId: id } });
      await tx.transaction.update({
        where: { id },
        data: {
          ...next,
          editedFields,
          accountId: data.accountId || null,
          type: data.type,
          amount,
          note: data.note || null,
          cleared: data.cleared ?? existing.cleared,
          ...(splits.length > 0
            ? { splits: { create: splits.map((s) => ({ categoryId: s.categoryId, amount: s.amount })) } }
            : {}),
          ...(tagIds !== null ? { tags: { set: tagIds.map((id) => ({ id })) } } : {}),
        },
      });
    });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "transaction.update",
      entityType: "Transaction",
      entityId: id,
      summary: `${data.description} ${formatUSD(data.amount)}`,
    });
    revalidateAll();
  });
}

export async function deleteTransactionAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("EDIT_TRANSACTIONS");
    const existing = await prisma.transaction.findFirst({ where: { id, householdId, deletedAt: null } });
    if (!existing) throw new UserError("Transaction not found");
    // Soft delete: keep the row so it can be restored from the trash and so a
    // re-imported Plaid charge matches on plaidTransactionId instead of
    // duplicating.
    await prisma.transaction.update({ where: { id }, data: { deletedAt: new Date() } });
    await recordAudit({
      householdId,
      actorId: userId,
      action: "transaction.delete",
      entityType: "Transaction",
      entityId: id,
      summary: `${existing.description} ${formatUSD(existing.amount)}`,
    });
    revalidateAll();
  });
}

export async function restoreTransactionAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const existing = await prisma.transaction.findFirst({ where: { id, householdId, deletedAt: { not: null } } });
    if (!existing) throw new UserError("Transaction not found");
    await prisma.transaction.update({ where: { id }, data: { deletedAt: null } });
    revalidateAll();
  });
}

export async function permanentDeleteTransactionAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const existing = await prisma.transaction.findFirst({ where: { id, householdId, deletedAt: { not: null } } });
    if (!existing) throw new UserError("Transaction not found");
    await prisma.transaction.delete({ where: { id } });
    revalidateAll();
  });
}

// Load the recently-deleted transactions for the trash view. Demo mode has no
// trash (deletes are no-ops there), so it always comes back empty.
export async function listDeletedTransactionsAction(): Promise<DeletedTransactionDTO[]> {
  if (isDemoMode()) return [];
  const { householdId } = await requireCapability("VIEW_TRANSACTIONS");
  return getDeletedTransactions(householdId);
}

// Scan for duplicate Plaid transactions (same account/date/amount/type/
// description, kept as more than one non-deleted row) and report what could be
// removed. This is the self-serve path for a self-hosted box where there's no
// shell access to the DB. Demo mode has nothing to dedup.
export async function scanDuplicateTransactionsAction(): Promise<DedupScan> {
  if (isDemoMode()) return { groups: [], removableCount: 0 };
  const { householdId } = await requireCapability("VIEW_TRANSACTIONS");
  return scanDuplicateTransactions(householdId);
}

// Remove the duplicate copies of the selected groups, keeping the oldest in
// each. `keepIds` names the groups (by their kept row) the user checked. Soft
// sends the copies to the trash (recoverable); hard deletes them outright.
export async function removeDuplicateTransactionsAction(
  mode: "soft" | "hard",
  keepIds: string[],
): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    await removeDuplicateTransactions(householdId, mode, keepIds);
    revalidateAll();
  });
}

// Accept a duplicate group as legitimate (two identical charges that both
// really happened) so it stops showing up in the scan.
export async function ignoreDuplicateGroupAction(ids: string[]): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    await ignoreDuplicateGroup(householdId, ids);
    revalidateAll();
  });
}

export async function setClearedAction(id: string, cleared: boolean): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const existing = await prisma.transaction.findFirst({ where: { id, householdId } });
    if (!existing) throw new UserError("Transaction not found");
    await prisma.transaction.update({ where: { id }, data: { cleared } });
    revalidateAll();
  });
}

// ---------------------------------------------------------------------------
// Bulk operations (driven by multi-select on the Transactions list). Each is
// scoped to the user, so a stray id can never touch another user's
// data.
// ---------------------------------------------------------------------------

const idsSchema = z.array(z.string().min(1)).min(1, "Select at least one transaction").max(BULK_ID_LIMIT);

export async function bulkSetCategoryAction(ids: string[], categoryId: string | null): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const list = idsSchema.parse(ids);
    if (categoryId) {
      const c = await prisma.category.findFirst({ where: { id: categoryId, householdId } });
      if (!c) throw new UserError("Category not found");
    }
    // Setting a single category supersedes any splits on the selected rows.
    await prisma.$transaction([
      prisma.transactionSplit.deleteMany({ where: { transaction: { householdId, id: { in: list } } } }),
      prisma.transaction.updateMany({ where: { householdId, id: { in: list } }, data: { categoryId } }),
      ...markEdited(householdId, list, "categoryId"),
    ]);
    revalidateAll();
  });
}

export async function bulkAddTagAction(ids: string[], tagId: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const list = idsSchema.parse(ids);
    const tag = await prisma.tag.findFirst({ where: { id: tagId, householdId } });
    if (!tag) throw new UserError("Tag not found");
    // updateMany cannot touch m2m relations, and connect on an existing pair
    // violates the join table's unique constraint - per-row updates, new rows only.
    const rows = await prisma.transaction.findMany({
      where: { householdId, id: { in: list }, NOT: { tags: { some: { id: tagId } } } },
      select: { id: true },
    });
    await prisma.$transaction([
      ...rows.map((t) =>
        prisma.transaction.update({ where: { id: t.id }, data: { tags: { connect: { id: tagId } } } }),
      ),
      ...markEdited(householdId, rows.map((t) => t.id), "tags"),
    ]);
    revalidateAll();
  });
}

export async function bulkRemoveTagAction(ids: string[], tagId: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const list = idsSchema.parse(ids);
    const tag = await prisma.tag.findFirst({ where: { id: tagId, householdId } });
    if (!tag) throw new UserError("Tag not found");
    const rows = await prisma.transaction.findMany({
      where: { householdId, id: { in: list }, tags: { some: { id: tagId } } },
      select: { id: true },
    });
    await prisma.$transaction([
      ...rows.map((t) =>
        prisma.transaction.update({ where: { id: t.id }, data: { tags: { disconnect: { id: tagId } } } }),
      ),
      ...markEdited(householdId, rows.map((t) => t.id), "tags"),
    ]);
    revalidateAll();
  });
}

export async function bulkSetAccountAction(ids: string[], accountId: string | null): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const list = idsSchema.parse(ids);
    if (accountId) {
      const a = await prisma.financialAccount.findFirst({ where: { id: accountId, householdId } });
      if (!a) throw new UserError("Account not found");
    }
    await prisma.transaction.updateMany({ where: { householdId, id: { in: list } }, data: { accountId } });
    revalidateAll();
  });
}

export async function bulkSetClearedAction(ids: string[], cleared: boolean): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const list = idsSchema.parse(ids);
    await prisma.transaction.updateMany({ where: { householdId, id: { in: list } }, data: { cleared } });
    revalidateAll();
  });
}

export async function bulkDeleteTransactionsAction(ids: string[]): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId, userId } = await requireCapability("EDIT_TRANSACTIONS");
    const list = idsSchema.parse(ids);
    const { count } = await prisma.transaction.updateMany({
      where: { householdId, id: { in: list }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    // One entry for the whole batch: a hundred per-row entries would bury
    // everything else in the log.
    await recordAudit({
      householdId,
      actorId: userId,
      action: "transaction.bulkDelete",
      entityType: "Transaction",
      summary: `${count} transaction(s) deleted`,
    });
    revalidateAll();
  });
}

const convertSchema = recurringSchema;
export type ConvertToRecurringInput = z.input<typeof convertSchema>;

/**
 * Promote an existing one-off transaction into a recurring series. Builds the
 * rule from the transaction's own fields (anchored at its date) and links the
 * source transaction to it so the start-date occurrence isn't double-counted.
 */
export async function convertToRecurringAction(id: string, input: ConvertToRecurringInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_RECURRING");
    const txn = await prisma.transaction.findFirst({ where: { id, householdId } });
    if (!txn) throw new UserError("Transaction not found");
    if (isRefund(txn)) throw new UserError("A refund can't repeat");
    if (txn.recurringRuleId) throw new UserError("This transaction is already part of a recurring series.");
    const data = convertSchema.parse(input);

    await prisma.$transaction(async (tx) => {
      const rule = await tx.recurringRule.create({
        data: {
          householdId,
          description: txn.description,
          versions: {
            create: [{
              effectiveFrom: txn.date,
              accountId: txn.accountId,
              categoryId: txn.categoryId,
              type: txn.type,
              amount: txn.amount,
              note: txn.note,
              frequency: data.frequency,
              interval: data.interval ?? 1,
              dayOfMonth: data.dayOfMonth ?? null,
              weekday: data.weekday ?? null,
              startDate: txn.date,
              endDate: data.endDate ? parseISODay(data.endDate) : null,
            }],
          },
        },
      });
      await tx.transaction.update({ where: { id }, data: { recurringRuleId: rule.id } });
    });

    revalidatePath("/recurring");
    revalidateAll();
  });
}

/**
 * Turn a projected recurring occurrence into a concrete transaction (e.g. when
 * a bill is actually paid). Idempotent per (rule, date).
 */
export async function materializeOccurrenceAction(ruleId: string, dateISO: string, cleared = true): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const found = await prisma.recurringRule.findFirst({
      where: { id: ruleId, householdId },
      include: versionsInclude,
    });
    if (!found) throw new UserError("Recurring rule not found");
    const date = parseISODay(dateISO);
    // Materialize with the rule as it stood on the occurrence's own date.
    const rule = flattenAsOf(found, date);

    const existing = await prisma.transaction.findFirst({
      where: { householdId, recurringRuleId: ruleId, date, deletedAt: null },
    });
    if (existing) {
      await prisma.transaction.update({ where: { id: existing.id }, data: { cleared } });
    } else {
      await prisma.transaction.create({
        data: {
          householdId,
          accountId: rule.accountId,
          categoryId: rule.categoryId,
          type: rule.type,
          amount: rule.amount,
          date,
          description: rule.description,
          note: rule.note,
          cleared,
          recurringRuleId: rule.id,
        },
      });
    }
    revalidateAll();
  });
}

// ---------------------------------------------------------------------------
// Transfer pairing - links the two sides of a money movement (e.g. the CC
// payment leaving checking and the credit landing on the card) so neither
// counts as income or spending.
// ---------------------------------------------------------------------------

export async function pairTransfersAction(idA: string, idB: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const txns = await prisma.transaction.findMany({ where: { id: { in: [idA, idB] }, householdId } });
    if (txns.length !== 2) throw new UserError("Transaction not found");
    const [a, b] = txns;
    if (a.type === b.type) throw new UserError("A transfer pair needs one expense and one income.");
    if (a.isTransfer || b.isTransfer) throw new UserError("One of these is already part of a transfer pair.");
    const expense = a.type === "EXPENSE" ? a : b;
    const income = a.type === "EXPENSE" ? b : a;
    await prisma.$transaction([
      prisma.transaction.update({ where: { id: expense.id }, data: { isTransfer: true, transferPeerId: income.id } }),
      prisma.transaction.update({ where: { id: income.id }, data: { isTransfer: true } }),
      ...markEdited(householdId, [expense.id, income.id], "isTransfer"),
    ]);
    revalidateAll();
  });
}

export async function unpairTransferAction(id: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("EDIT_TRANSACTIONS");
    const txn = await prisma.transaction.findFirst({
      where: { id, householdId },
      include: { transferPeer: true, transferPeerOf: true },
    });
    if (!txn) throw new UserError("Transaction not found");
    if (!txn.isTransfer) throw new UserError("This transaction is not part of a transfer pair.");
    const peer = txn.transferPeer ?? txn.transferPeerOf;
    await prisma.$transaction([
      prisma.transaction.update({ where: { id: txn.id }, data: { isTransfer: false, transferPeerId: null } }),
      ...(peer
        ? [prisma.transaction.update({ where: { id: peer.id }, data: { isTransfer: false, transferPeerId: null } })]
        : []),
      ...markEdited(householdId, peer ? [txn.id, peer.id] : [txn.id], "isTransfer"),
    ]);
    revalidateAll();
  });
}

// ---------------------------------------------------------------------------
// Global search - queries the entire transaction history (all accounts, all
// time) by description/note text, with an optional amount match. Drives the
// ⌘K command palette.
// ---------------------------------------------------------------------------

export interface SearchHit {
  id: string;
  date: string;
  description: string;
  amount: number;
  type: TxnType;
  categoryId: string | null;
  accountId: string | null;
  note: string | null;
}

export async function searchTransactionsAction(query: string): Promise<SearchHit[]> {
  if (isDemoMode()) return [];
  const { householdId } = await requireCapability("VIEW_TRANSACTIONS");
  const q = query.trim();
  if (q.length < 2) return [];

  // If the query looks like a number, also match transactions at that amount
  // (within a cent) so "42.50" finds the $42.50 charge.
  const numeric = Number(q.replace(/[$,]/g, ""));
  const amountClause =
    Number.isFinite(numeric) && numeric > 0
      ? [{ amount: { gte: numeric - 0.005, lte: numeric + 0.005 } }]
      : [];

  const rows = await prisma.transaction.findMany({
    where: {
      householdId,
      deletedAt: null,
      OR: [
        { description: { contains: q, mode: "insensitive" } },
        { note: { contains: q, mode: "insensitive" } },
        ...amountClause,
      ],
    },
    orderBy: { date: "desc" },
    take: 50,
    select: {
      id: true, date: true, description: true, amount: true,
      type: true, categoryId: true, accountId: true, note: true,
    },
  });

  return rows.map((t) => ({
    id: t.id,
    date: t.date.toISOString().slice(0, 10),
    description: t.description,
    amount: Number(t.amount),
    type: t.type,
    categoryId: t.categoryId,
    accountId: t.accountId,
    note: t.note,
  }));
}

function revalidateAll() {
  revalidatePath("/");
  revalidatePath("/calendar");
  revalidatePath("/transactions");
  revalidatePath("/trends");
}

// ---------------------------------------------------------------------------
// Select all matching
// ---------------------------------------------------------------------------

/** Mirrors the URL params the transactions page and CSV export both read. */
const scopeSchema = z.object({
  m: z.string().optional(),
  range: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  q: z.string().optional(),
  type: z.string().optional(),
  status: z.string().optional(),
  category: z.string().optional(),
  account: z.string().optional(),
  tag: z.string().optional(),
  recurring: z.string().optional(),
  amin: z.string().optional(),
  amax: z.string().optional(),
});

export type SelectionScope = z.input<typeof scopeSchema>;

export interface MatchingIdsResult {
  ids: string[];
  /** How many rows matched, which exceeds ids.length when the cap kicked in. */
  total: number;
  /** True when only the first BULK_ID_LIMIT of the matches came back. */
  truncated: boolean;
}

/**
 * Every transaction id matching the list's current range and filters, so the
 * user can bulk-edit rows past the loaded page. Resolving the scope here rather
 * than trusting a client-sent id list keeps the selection householdId-scoped, and
 * re-uses the same range and filter parsing the page itself ran.
 */
export async function matchingTransactionIdsAction(scope: SelectionScope): Promise<MatchingIdsResult> {
  const { householdId } = await requireCapability("VIEW_TRANSACTIONS");
  const params = scopeSchema.parse(scope);
  const { startISO, endISO } = resolveTransactionsRange(params, await userTodayISO());
  const ids = await getMatchingTransactionIds(householdId, startISO, endISO, parseTransactionFilters(params));
  return { ids: ids.slice(0, BULK_ID_LIMIT), total: ids.length, truncated: ids.length > BULK_ID_LIMIT };
}
