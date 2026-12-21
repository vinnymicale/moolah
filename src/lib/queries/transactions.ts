import { prisma } from "@/lib/prisma";
import { toNumber } from "@/lib/money";
import { isoDay } from "@/lib/dates";
import { isEffectiveTransfer } from "@/lib/transfers";
import type { TxnType } from "@/generated/prisma/enums";
import type { Prisma } from "@/generated/prisma/client";
import type { AttachmentDTO } from "@/lib/attachments";

export interface TransactionSplitDTO {
  categoryId: string | null;
  amount: number;
}

export interface TransactionDTO {
  id: string;
  type: TxnType;
  amount: number;
  date: string; // ISO day
  description: string;
  note: string | null;
  accountId: string | null;
  categoryId: string | null;
  cleared: boolean;
  /** The stored transfer flag (explicit pairing only). */
  isTransfer: boolean;
  /**
   * Whether this counts as a transfer for income/expense totals: the stored
   * flag OR the CC-payment-credit heuristic. Use this, not isTransfer, when
   * summing - see {@link isEffectiveTransfer}.
   */
  effectiveTransfer: boolean;
  /** Checked off against a bank statement. */
  reconciled?: boolean;
  recurringRuleId: string | null;
  plaidTransactionId: string | null;
  merchantLogoUrl: string | null;
  merchantWebsite: string | null;
  /** Per-category split parts. Empty when the transaction has a single category. */
  splits: TransactionSplitDTO[];
  tags: { id: string; name: string; color: string }[];
  /** Attachment metadata for the paperclip indicator and the modal list. */
  attachments: AttachmentDTO[];
}

/** Sentinel filter values for "no category" / "no account" rows. */
export const UNCATEGORIZED_ID = "__uncategorized__";
export const NO_ACCOUNT_ID = "__none__";
/** Sentinel for "not linked to a recurring rule". */
export const NO_RECURRING_ID = "__onetime__";

/**
 * Server-side filters for the transactions list. Empty arrays / strings mean
 * "no constraint". Category/account arrays may include the sentinels above.
 */
export interface TransactionFilters {
  search: string;
  /** Set when `search` parses as an amount query; suppresses the text search. */
  amount?: { min: number | null; max: number | null } | null;
  types: TxnType[];
  statuses: ("CLEARED" | "PENDING")[];
  categoryIds: string[];
  accountIds: string[];
  tagIds: string[];
  /** Recurring rule ids; may include NO_RECURRING_ID for one-off transactions. */
  recurringIds: string[];
}

export const EMPTY_TRANSACTION_FILTERS: TransactionFilters = {
  search: "",
  amount: null,
  types: [],
  statuses: [],
  categoryIds: [],
  accountIds: [],
  tagIds: [],
  recurringIds: [],
};

export const TRANSACTIONS_PAGE_SIZE = 100;

/** The split parts a category filter covers. */
function splitCategoryWhere(categoryIds: string[]): Prisma.TransactionSplitWhereInput {
  const ids = categoryIds.filter((v) => v !== UNCATEGORIZED_ID);
  return {
    OR: [{ categoryId: { in: ids } }, ...(categoryIds.includes(UNCATEGORIZED_ID) ? [{ categoryId: null }] : [])],
  };
}

function transactionWhere(
  householdId: string,
  startISO: string,
  endISO: string,
  filters: TransactionFilters,
): Prisma.TransactionWhereInput {
  const and: Prisma.TransactionWhereInput[] = [];
  if (filters.types.length > 0) and.push({ type: { in: filters.types } });
  // Both statuses selected is the same as no constraint.
  if (filters.statuses.length === 1) and.push({ cleared: filters.statuses[0] === "CLEARED" });
  if (filters.categoryIds.length > 0) {
    const ids = filters.categoryIds.filter((v) => v !== UNCATEGORIZED_ID);
    const or: Prisma.TransactionWhereInput[] = [];
    if (ids.length > 0) or.push({ categoryId: { in: ids } });
    // A split transaction has no category of its own; its parts do.
    if (filters.categoryIds.includes(UNCATEGORIZED_ID)) or.push({ categoryId: null, splits: { none: {} } });
    or.push({ splits: { some: splitCategoryWhere(filters.categoryIds) } });
    and.push({ OR: or });
  }
  if (filters.accountIds.length > 0) {
    const ids = filters.accountIds.filter((v) => v !== NO_ACCOUNT_ID);
    const or: Prisma.TransactionWhereInput[] = [];
    if (ids.length > 0) or.push({ accountId: { in: ids } });
    if (filters.accountIds.includes(NO_ACCOUNT_ID)) or.push({ accountId: null });
    and.push({ OR: or });
  }
  if (filters.tagIds.length > 0) {
    and.push({ tags: { some: { id: { in: filters.tagIds } } } });
  }
  if (filters.recurringIds.length > 0) {
    const ids = filters.recurringIds.filter((v) => v !== NO_RECURRING_ID);
    const or: Prisma.TransactionWhereInput[] = [];
    if (ids.length > 0) or.push({ recurringRuleId: { in: ids } });
    if (filters.recurringIds.includes(NO_RECURRING_ID)) or.push({ recurringRuleId: null });
    and.push({ OR: or });
  }
  if (filters.amount) {
    const { min, max } = filters.amount;
    // Refunds are stored negative but shown, and searched for, as positive.
    const from = min ?? 0;
    and.push({
      OR: [
        { amount: { gte: from, ...(max !== null ? { lte: max } : {}) } },
        { amount: { lte: -from, ...(max !== null ? { gte: -max } : {}) } },
      ],
    });
  }
  if (filters.search) {
    const q = filters.search;
    and.push({
      OR: [
        { description: { contains: q, mode: "insensitive" } },
        { note: { contains: q, mode: "insensitive" } },
        { category: { is: { name: { contains: q, mode: "insensitive" } } } },
        { splits: { some: { category: { is: { name: { contains: q, mode: "insensitive" } } } } } },
      ],
    });
  }
  return {
    householdId,
    deletedAt: null,
    date: { gte: new Date(`${startISO}T00:00:00.000Z`), lte: new Date(`${endISO}T00:00:00.000Z`) },
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

const ATTACHMENT_SELECT = { select: { id: true, filename: true, mimeType: true, size: true } } as const;

type TransactionRow = Prisma.TransactionGetPayload<{
  include: {
    splits: true;
    account: { select: { type: true } };
    tags: { select: { id: true; name: true; color: true } };
    attachments: { select: { id: true; filename: true; mimeType: true; size: true } };
  };
}>;

function toTransactionDTO(t: TransactionRow): TransactionDTO {
  return {
    id: t.id,
    type: t.type,
    amount: toNumber(t.amount),
    date: isoDay(t.date),
    description: t.description,
    note: t.note,
    accountId: t.accountId,
    categoryId: t.categoryId,
    cleared: t.cleared,
    isTransfer: t.isTransfer,
    effectiveTransfer: isEffectiveTransfer({
      type: t.type,
      isTransfer: t.isTransfer,
      accountType: t.account?.type ?? null,
    }),
    reconciled: t.reconciliationId !== null,
    recurringRuleId: t.recurringRuleId,
    plaidTransactionId: t.plaidTransactionId,
    merchantLogoUrl: t.merchantLogoUrl,
    merchantWebsite: t.merchantWebsite,
    splits: t.splits.map((s) => ({ categoryId: s.categoryId, amount: toNumber(s.amount) })),
    tags: t.tags.map((x) => ({ id: x.id, name: x.name, color: x.color })),
    attachments: t.attachments.map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size })),
  };
}

export async function getTransactionsBetween(
  householdId: string,
  startISO: string,
  endISO: string,
  filters: TransactionFilters = EMPTY_TRANSACTION_FILTERS,
): Promise<TransactionDTO[]> {
  const rows = await prisma.transaction.findMany({
    where: transactionWhere(householdId, startISO, endISO, filters),
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    include: {
      splits: true,
      account: { select: { type: true } },
      tags: { select: { id: true, name: true, color: true } },
      attachments: ATTACHMENT_SELECT,
    },
  });
  return rows.map(toTransactionDTO);
}

/**
 * Ids of every row matching the range and filters, with no rows loaded. Backs
 * "select all matching" on the list: the client needs the full id set to run a
 * bulk action over rows it never rendered, and nothing else about them.
 */
export async function getMatchingTransactionIds(
  householdId: string,
  startISO: string,
  endISO: string,
  filters: TransactionFilters = EMPTY_TRANSACTION_FILTERS,
): Promise<string[]> {
  const rows = await prisma.transaction.findMany({
    where: transactionWhere(householdId, startISO, endISO, filters),
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

export interface TransactionsPageDTO {
  items: TransactionDTO[];
  /** Rows matching the filters across all pages. */
  total: number;
  page: number;
  pageCount: number;
  /** Income/expense sums over ALL matching rows, transfers excluded. */
  income: number;
  expense: number;
}

/**
 * One page of filtered transactions plus whole-result-set totals, so the
 * client never holds more than a page of rows. Transfers are excluded from
 * the income/expense sums the same way isEffectiveTransfer does it: the
 * stored flag, plus INCOME rows on credit-card accounts.
 */
export async function getTransactionsPage(
  householdId: string,
  startISO: string,
  endISO: string,
  filters: TransactionFilters = EMPTY_TRANSACTION_FILTERS,
  page = 1,
): Promise<TransactionsPageDTO> {
  const where = transactionWhere(householdId, startISO, endISO, filters);
  const notCreditCardIncome: Prisma.TransactionWhereInput = {
    OR: [{ accountId: null }, { account: { type: { not: "CREDIT_CARD" } } }],
  };
  // Under a category filter, a split transaction counts for its matching parts
  // rather than its full amount.
  const byCategory = filters.categoryIds.length > 0;
  const sum = async (kind: Prisma.TransactionWhereInput): Promise<number> => {
    const matching: Prisma.TransactionWhereInput = { AND: [where, { isTransfer: false }, kind] };
    const [whole, parts] = await Promise.all([
      prisma.transaction.aggregate({
        _sum: { amount: true },
        where: byCategory ? { AND: [matching, { splits: { none: {} } }] } : matching,
      }),
      byCategory
        ? prisma.transactionSplit.aggregate({
            _sum: { amount: true },
            where: { AND: [splitCategoryWhere(filters.categoryIds), { transaction: matching }] },
          })
        : null,
    ]);
    return toNumber(whole._sum.amount ?? 0) + toNumber(parts?._sum.amount ?? 0);
  };
  const [total, income, expense] = await Promise.all([
    prisma.transaction.count({ where }),
    sum({ AND: [{ type: "INCOME" }, notCreditCardIncome] }),
    sum({ type: "EXPENSE" }),
  ]);
  const pageCount = Math.max(1, Math.ceil(total / TRANSACTIONS_PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const rows = await prisma.transaction.findMany({
    where,
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    include: {
      splits: true,
      account: { select: { type: true } },
      tags: { select: { id: true, name: true, color: true } },
      attachments: ATTACHMENT_SELECT,
    },
    skip: (safePage - 1) * TRANSACTIONS_PAGE_SIZE,
    take: TRANSACTIONS_PAGE_SIZE,
  });
  return {
    items: rows.map(toTransactionDTO),
    total,
    page: safePage,
    pageCount,
    income,
    expense,
  };
}

export interface DeletedTransactionDTO {
  id: string;
  type: TxnType;
  amount: number;
  date: string; // ISO day
  description: string;
  accountId: string | null;
  categoryId: string | null;
  /** When the row was deleted, as a full ISO timestamp. */
  deletedAt: string;
}

/**
 * Recently soft-deleted transactions, newest deletion first. Powers the trash
 * view where rows can be restored or purged. Capped so the list stays bounded.
 */
export async function getDeletedTransactions(householdId: string, limit = 200): Promise<DeletedTransactionDTO[]> {
  const rows = await prisma.transaction.findMany({
    where: { householdId, deletedAt: { not: null } },
    orderBy: { deletedAt: "desc" },
    take: limit,
    select: { id: true, type: true, amount: true, date: true, description: true, accountId: true, categoryId: true, deletedAt: true },
  });
  return rows.map((t) => ({
    id: t.id,
    type: t.type,
    amount: toNumber(t.amount),
    date: isoDay(t.date),
    description: t.description,
    accountId: t.accountId,
    categoryId: t.categoryId,
    deletedAt: t.deletedAt!.toISOString(),
  }));
}
