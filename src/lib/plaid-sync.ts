// Plaid transaction sync engine.
//
// Uses Plaid's cursor-based /transactions/sync so only new/modified/removed
// transactions are fetched after the first run. Designed to be called from an
// API route so it runs entirely server-side (access tokens never touch
// the browser).

import { getPlaidClient } from "./plaid";
import { decryptSecret } from "./crypto";
import { isRefund } from "@/lib/refunds";
import { categoriesByName } from "@/lib/category-names";
import { prisma } from "./prisma";
import { parseISODay, isoDay } from "./dates";
import { currentVersion, expandOccurrences, expandVersioned } from "./recurrence";
import { versionsInclude } from "./recurring-versions";
import { findTransferPairs, type MatchableTxn, type TransferPair } from "./transfer-match";
import { evaluateRules, splitByRatio, withLiveReferences, type RuleAction, type RuleCondition, type RuleLike } from "./rules";
import { captureNetWorthSnapshot } from "./snapshots";
import { toCents } from "./money";
import type { Transaction as PlaidTransaction } from "plaid";
import type { Prisma } from "@/generated/prisma/client";
import type { TxnType } from "@/generated/prisma/enums";

// ── Plaid account type → our AccountType ─────────────────────────────────────

// ── Plaid category → our default-category name (best-effort) ─────────────────

export const CATEGORY_MAP: Record<string, string> = {
  INCOME: "Salary",
  INCOME_DIVIDENDS: "Investment Income",
  INCOME_INTEREST_EARNED: "Interest",
  INCOME_RETIREMENT_PENSION: "Salary",
  INCOME_TAX_REFUND: "Refund",
  INCOME_WAGES: "Salary",
  TRANSFER_IN: "Other Income",
  LOAN_PAYMENTS: "Debt Payment",
  LOAN_PAYMENTS_CAR_PAYMENT: "Debt Payment",
  LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT: "Education",
  BANK_FEES: "Fees",
  ENTERTAINMENT: "Entertainment",
  ENTERTAINMENT_MUSIC_AND_AUDIO: "Subscriptions",
  ENTERTAINMENT_SPORTING_EVENTS: "Entertainment",
  ENTERTAINMENT_TV_AND_MOVIES: "Subscriptions",
  ENTERTAINMENT_VIDEO_GAMES: "Entertainment",
  FOOD_AND_DRINK: "Dining Out",
  FOOD_AND_DRINK_COFFEE: "Dining Out",
  FOOD_AND_DRINK_GROCERIES: "Groceries",
  FOOD_AND_DRINK_RESTAURANT: "Dining Out",
  GENERAL_MERCHANDISE: "Shopping",
  GENERAL_MERCHANDISE_ONLINE_MARKETPLACES: "Shopping",
  GENERAL_MERCHANDISE_SUPERSTORES: "Groceries",
  GENERAL_SERVICES: "Other Expense",
  HOME_IMPROVEMENT: "Home Maintenance",
  MEDICAL: "Health",
  MEDICAL_PHARMACIES: "Health",
  PERSONAL_CARE: "Personal Care",
  RENT_AND_UTILITIES: "Utilities",
  RENT_AND_UTILITIES_GAS_AND_ELECTRICITY: "Utilities",
  RENT_AND_UTILITIES_INTERNET_AND_CABLE: "Internet / Phone",
  RENT_AND_UTILITIES_RENT: "Rent / Mortgage",
  RENT_AND_UTILITIES_TELEPHONE: "Internet / Phone",
  RENT_AND_UTILITIES_WATER: "Utilities",
  TRANSPORTATION: "Transportation",
  TRANSPORTATION_FUEL: "Gas / Fuel",
  TRANSPORTATION_PARKING: "Transportation",
  TRANSPORTATION_TOLLS: "Transportation",
  TRAVEL: "Travel",
  TRAVEL_FLIGHTS: "Travel",
  TRAVEL_LODGING: "Travel",
};

export function plaidCategoryToName(primaryCategory: string, detailCategory?: string): string | null {
  // Plaid's detailed category already includes the primary prefix
  // (e.g. "FOOD_AND_DRINK_RESTAURANT"), so use it directly as the map key.
  if (detailCategory && CATEGORY_MAP[detailCategory]) return CATEGORY_MAP[detailCategory];
  return CATEGORY_MAP[primaryCategory] ?? null;
}

// ── Recurring-rule matching (pure) ───────────────────────────────────────────

const TOKEN_NOISE = new Set(["ach", "the", "and", "from", "purchase", "payment", "withdrawal", "autopay", "early", "pay"]);

/** Tokenise a description to meaningful lowercase words (length >= 3). */
type BrandingSource = {
  logo_url?: string | null;
  website?: string | null;
  counterparties?: { type: string; logo_url: string | null; website: string | null }[] | null;
};

/**
 * Merchant logo and website for a Plaid transaction. Plaid often leaves the
 * top-level fields empty and puts them on a counterparty instead, so fall back
 * to the merchant counterparty, then any counterparty that has branding. The
 * logo ends up in an <img src>, so only https URLs are kept.
 */
export function merchantBranding(txn: BrandingSource): { merchantLogoUrl: string | null; merchantWebsite: string | null } {
  const cps = txn.counterparties ?? [];
  const cp =
    cps.find((c) => c.type === "merchant" && (c.logo_url || c.website)) ??
    cps.find((c) => c.logo_url || c.website);
  const logo = txn.logo_url || cp?.logo_url || null;
  return {
    merchantLogoUrl: logo && logo.startsWith("https://") ? logo : null,
    merchantWebsite: txn.website || cp?.website || null,
  };
}

/** Plaid dates are bare YYYY-MM-DD strings; pin them to UTC midnight. */
export function plaidDay(s: string | null | undefined): Date | null {
  return s ? new Date(`${s}T00:00:00Z`) : null;
}

/**
 * Plaid reports mortgage `loan_term` as free text - "30 year", "360 months",
 * "15-year fixed". Pull a month count out of it, or null when it doesn't parse.
 */
export function parseLoanTerm(term: string | null | undefined): number | null {
  if (!term) return null;
  const m = /(\d+)\s*[-\s]?\s*(year|yr|month|mo)/i.exec(term);
  if (!m) return null;
  const n = Number(m[1]);
  if (!n) return null;
  const months = /^y/i.test(m[2]) ? n * 12 : n;
  return months > 0 && months <= 1200 ? months : null;
}

/** Whole months between two days, used to derive a term from a payoff date. */
export function monthsBetweenDays(start: Date | null, end: Date | null): number | null {
  if (!start || !end) return null;
  const months =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (end.getUTCMonth() - start.getUTCMonth());
  return months > 0 && months <= 1200 ? months : null;
}

export function tokens(s: string): Set<string> {
  return new Set(
    s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !TOKEN_NOISE.has(t)),
  );
}

/** True if the two descriptions share a meaningful token or a >=5-char substring. */
export function descriptionMatches(txnDesc: string, ruleDesc: string): boolean {
  const ta = tokens(txnDesc);
  const tb = tokens(ruleDesc);
  for (const t of tb) if (ta.has(t)) return true;
  // Also check substring: "sunrun" inside "SUNRUN PURCHASE".
  const la = txnDesc.toLowerCase().replace(/[^a-z0-9]/g, "");
  const lb = ruleDesc.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const t of tb) if (t.length >= 5 && la.includes(t)) return true;
  for (const t of ta) if (t.length >= 5 && lb.includes(t)) return true;
  return false;
}

/** The recurring-rule fields needed to match a transaction against a rule. */
export interface MatchableVersion {
  effectiveFrom: Date;
  type: TxnType;
  /** number, or a Prisma Decimal - coerced with Number() before comparison. */
  amount: number | { toString(): string };
  categoryId: string | null;
  frequency: Parameters<typeof expandOccurrences>[0]["frequency"];
  interval: number;
  startDate: Date;
  endDate: Date | null;
  dayOfMonth: number | null;
  weekday: number | null;
}

export interface MatchableRule {
  id: string;
  description: string;
  versions: MatchableVersion[];
}

/**
 * Return the best-matching rule id for a transaction, or null.
 *
 * Amount and type are compared against the version in force on the occurrence's
 * own date, so a charge from before a price rise still matches on the old price.
 *
 * Matching criteria:
 * - Amount within 15% of the rule amount
 * - A scheduled occurrence falls within +/-2 days of the transaction date
 * - EXPENSE: description must share a token with the rule name
 *   (prevents coincidental amount matches, e.g. Shell ~ YouTube)
 * - INCOME: no description check (bank ACH descriptions never match
 *   human-readable names like "Vinny's Paycheck")
 */
export function matchRecurringRule(
  rules: MatchableRule[],
  type: TxnType,
  date: Date,
  amount: number,
  description: string,
): string | null {
  const tolerance = amount * 0.15;
  const windowMs = 2 * 86_400_000;
  const windowStart = new Date(date.getTime() - windowMs);
  const windowEnd = new Date(date.getTime() + windowMs);

  for (const rule of rules) {
    if (type === "EXPENSE" && !descriptionMatches(description, rule.description)) continue;

    for (const { version } of expandVersioned(rule.versions, windowStart, windowEnd)) {
      if (version.type !== type) continue;
      if (Math.abs(Number(version.amount) - amount) > tolerance) continue;
      return rule.id;
    }
  }
  return null;
}

/** The category the matched rule carried on the transaction's own date. */
export function matchedCategoryId(
  rules: MatchableRule[],
  ruleId: string,
  date: Date,
): string | null {
  const rule = rules.find((r) => r.id === ruleId);
  return rule ? currentVersion(rule.versions, date).categoryId : null;
}

/**
 * Decide a transaction's final category. Order of precedence:
 * - an explicit automation-rule category (the most specific user intent)
 * - the category assigned to a matched recurring rule
 * - the category mapped from Plaid's own classification
 */
export function resolveCategoryId(args: {
  ruleCategoryId: string | null;
  recurringCategoryId: string | null;
  plaidCategoryId: string | null;
}): string | null {
  return args.ruleCategoryId ?? args.recurringCategoryId ?? args.plaidCategoryId;
}

// ── Main sync function ────────────────────────────────────────────────────────

export interface SyncResult {
  added: number;
  modified: number;
  removed: number;
  balancesUpdated: number;
}

export interface SyncOptions {
  /** Re-fetch all historical transactions from Plaid and fill in any categoryId
   *  that is currently null, without overwriting categories the user set manually. */
  recategorizeOnly?: boolean;
}

const KNOWN_ROW_SELECT = {
  id: true,
  plaidTransactionId: true,
  type: true,
  amount: true,
  categoryId: true,
  isTransfer: true,
  recurringRuleId: true,
  editedFields: true,
  tags: { select: { id: true } },
  splits: { select: { id: true, amount: true } },
} satisfies Prisma.TransactionSelect;

type KnownRow = Prisma.TransactionGetPayload<{ select: typeof KNOWN_ROW_SELECT }>;

/**
 * Sync a single Plaid item. Pass `householdId` to scope the item lookup to that
 * owner - the lookup throws if the item doesn't belong to them, so callers get
 * a defensive ownership check rather than relying on having pre-verified it.
 */
export async function syncPlaidItem(
  plaidItemId: string,
  householdId: string,
  opts?: SyncOptions,
): Promise<SyncResult> {
  const itemRow = await prisma.plaidItem.findUniqueOrThrow({
    where: { id: plaidItemId, householdId },
    include: {
      linkedAccounts: {
        include: { financialAccount: true },
      },
    },
  });
  // Tokens are encrypted at rest; decryptSecret passes legacy plaintext through.
  const item = { ...itemRow, accessToken: decryptSecret(itemRow.accessToken) };

  const plaidClient = await getPlaidClient(item.householdId);

  // Build a map from plaidAccountId → our linked account row.
  const linkedByPlaidId = new Map(item.linkedAccounts.map((a) => [a.plaidAccountId, a]));

  // Load the user's categories once so we can resolve names → ids.
  const categories = await prisma.category.findMany({ where: { householdId: item.householdId } });
  const catByName = categoriesByName(categories);

  const liveTagIds = new Set(
    (await prisma.tag.findMany({ where: { householdId: item.householdId }, select: { id: true } })).map((t) => t.id),
  );

  // User-defined rules beat Plaid's generic category mapping. Split actions are
  // left to the explicit "apply to existing" backfill (they need a follow-up
  // write keyed on the new row id); sync applies category, rename, and transfer.
  const ruleRows = await prisma.rule.findMany({ where: { householdId: item.householdId }, orderBy: { priority: "asc" } });
  const automationRules = withLiveReferences(
    ruleRows.map((r): RuleLike => ({
      id: r.id,
      priority: r.priority,
      enabled: r.enabled,
      conditions: r.conditions as unknown as RuleCondition[],
      actions: r.actions as unknown as RuleAction[],
    })),
    { categoryIds: new Set(categories.map((c) => c.id)), tagIds: liveTagIds },
  );

  // Load recurring rules for matching. When a Plaid transaction lands on (or
  // within 2 days of) a rule's scheduled occurrence, we link the transaction
  // to that rule so the calendar suppresses the virtual projection in favour
  // of the live bank data.
  const rules = await prisma.recurringRule.findMany({
    where: { householdId: item.householdId, archived: false },
    include: versionsInclude,
  });

  const matchRule = (type: TxnType, date: Date, amount: number, description: string) =>
    matchRecurringRule(rules, type, date, amount, description);

  const result: SyncResult = { added: 0, modified: 0, removed: 0, balancesUpdated: 0 };
  const newTxnIds: string[] = [];

  const findKnown = async (plaidIds: string[]) =>
    prisma.transaction.findMany({
      where: { householdId: item.householdId, plaidTransactionId: { in: plaidIds } },
      select: KNOWN_ROW_SELECT,
    });

  const interpret = (txn: PlaidTransaction, financialAccountId: string) => {
    // Plaid: positive amount = money out (expense), negative = money in (income).
    const type: TxnType = txn.amount < 0 ? "INCOME" : "EXPENSE";
    const amount = Math.abs(txn.amount);
    const primary = txn.personal_finance_category?.primary ?? "";
    const detailed = txn.personal_finance_category?.detailed ?? "";
    const catName = plaidCategoryToName(primary, detailed);
    const rawDescription = txn.merchant_name ?? txn.name;
    const effect = evaluateRules(
      { description: rawDescription, amountDollars: amount, accountId: financialAccountId, type },
      automationRules,
    );
    const description = effect.description ?? rawDescription;
    // authorized_date is when the purchase was made; date is when it posted.
    const date = parseISODay(txn.authorized_date ?? txn.date);
    const recurringRuleId = matchRule(type, date, amount, description);
    return {
      // What the bank is the authority on, whatever the user has changed.
      bank: {
        type,
        amount,
        cleared: !txn.pending,
        plaidPrimaryCategory: primary || null,
        plaidDetailedCategory: detailed || null,
        ...merchantBranding(txn),
      },
      description,
      date,
      recurringRuleId,
      isTransfer: effect.markTransfer ?? false,
      categoryId: resolveCategoryId({
        ruleCategoryId: effect.categoryId ?? null,
        recurringCategoryId: recurringRuleId ? matchedCategoryId(rules, recurringRuleId, date) : null,
        plaidCategoryId: catName ? catByName.get(catName.toLowerCase())?.id ?? null : null,
      }),
      tagIds: effect.addTagIds ?? [],
    };
  };
  type Interpreted = ReturnType<typeof interpret>;

  /**
   * Bring a row we already have up to date. The bank wins on amount and status;
   * a category, transfer mark or recurring link is only filled in where the row
   * has none, and nothing the user edited is touched.
   */
  const updateKnown = async (row: KnownRow, txn: PlaidTransaction, next: Interpreted) => {
    const edited = new Set(row.editedFields);
    // The bank only sees money coming in; that it's a refund is the user's call.
    const bank =
      isRefund(row) && next.bank.type === "INCOME"
        ? { ...next.bank, type: "EXPENSE" as const, amount: -next.bank.amount }
        : next.bank;
    const newTagIds = edited.has("tags") ? [] : next.tagIds.filter((id) => !row.tags.some((t) => t.id === id));
    await prisma.transaction.update({
      where: { id: row.id },
      data: {
        ...bank,
        plaidTransactionId: txn.transaction_id,
        ...(edited.has("description") ? {} : { description: next.description }),
        ...(edited.has("date") ? {} : { date: next.date }),
        ...(edited.has("recurringRuleId") || row.recurringRuleId ? {} : { recurringRuleId: next.recurringRuleId }),
        ...(edited.has("categoryId") || row.categoryId || row.splits.length > 0 ? {} : { categoryId: next.categoryId }),
        ...(edited.has("isTransfer") || row.isTransfer || opts?.recategorizeOnly ? {} : { isTransfer: next.isTransfer }),
        ...(newTagIds.length > 0 ? { tags: { connect: newTagIds.map((id) => ({ id })) } } : {}),
      },
    });
    if (row.splits.length > 0 && toCents(row.amount) !== toCents(bank.amount)) {
      const parts = row.splits.map((s) => ({ categoryId: s.id, ratio: Number(s.amount) }));
      await prisma.$transaction(
        splitByRatio(toCents(bank.amount), parts).map((p) =>
          prisma.transactionSplit.update({ where: { id: p.categoryId }, data: { amount: p.amountCents / 100 } }),
        ),
      );
    }
  };

  // ── Paginated transaction sync ──────────────────────────────────────────────
  // recategorizeOnly: start from the beginning of history so all transactions
  // are visited, but do not advance the item's real cursor when done.
  let cursor = opts?.recategorizeOnly ? undefined : (item.cursor ?? undefined);
  let hasMore = true;
  // Applied after the last page: the removal of a pending charge can arrive
  // before the posted version that should take over its row.
  const removedIds: string[] = [];

  while (hasMore) {
    const syncResponse = await plaidClient.transactionsSync({
      access_token: item.accessToken,
      cursor,
      count: 500,
    });
    const data = syncResponse.data;
    cursor = data.next_cursor;
    hasMore = data.has_more;
    removedIds.push(...data.removed.map((r) => r.transaction_id));

    const changes = [...data.added, ...data.modified];
    const known = new Map<string, KnownRow>();
    if (changes.length > 0) {
      const wanted = changes.flatMap((t) =>
        t.pending_transaction_id ? [t.transaction_id, t.pending_transaction_id] : [t.transaction_id],
      );
      for (const row of await findKnown(wanted)) known.set(row.plaidTransactionId!, row);
    }

    // When a pending charge posts, Plaid delivers the settled version under a
    // new id that points back at the pending one. Reuse the pending row, so the
    // note, tags, splits and receipts on it carry over.
    const takeKnown = async (txn: PlaidTransaction): Promise<KnownRow | undefined> => {
      const row = known.get(txn.transaction_id);
      const pendingId = txn.pending_transaction_id;
      const pending = pendingId ? known.get(pendingId) : undefined;
      if (!pendingId || !pending) return row;
      known.delete(pendingId);
      if (!row) {
        known.set(txn.transaction_id, pending);
        return pending;
      }
      await prisma.transaction.deleteMany({
        where: { plaidTransactionId: pendingId, householdId: item.householdId },
      });
      return row;
    };

    // --- ADDED ---
    for (const txn of data.added) {
      const accountId = linkedByPlaidId.get(txn.account_id)?.financialAccountId;
      if (!accountId) continue; // account not linked to a local account yet
      const next = interpret(txn, accountId);
      let row = await takeKnown(txn);

      // A full re-pull can return charges we already have under a brand-new
      // transaction_id - Plaid does not keep ids stable across a cursor reset.
      // If an existing row matches the charge by content, adopt it rather than
      // creating a duplicate.
      if (!row && opts?.recategorizeOnly) {
        row =
          (await prisma.transaction.findFirst({
            where: {
              householdId: item.householdId,
              deletedAt: null,
              accountId,
              date: next.date,
              description: next.description,
              OR: [
                { type: next.bank.type, amount: next.bank.amount },
                ...(next.bank.type === "INCOME" ? [{ type: "EXPENSE" as const, amount: -next.bank.amount }] : []),
              ],
            },
            select: KNOWN_ROW_SELECT,
          })) ?? undefined;
      }

      if (row) {
        await updateKnown(row, txn, next);
      } else {
        const created = await prisma.transaction.upsert({
          where: { plaidTransactionId: txn.transaction_id },
          // Only reached when another sync inserted it a moment ago.
          update: {},
          create: {
            ...next.bank,
            householdId: item.householdId,
            accountId,
            plaidTransactionId: txn.transaction_id,
            description: next.description,
            date: next.date,
            categoryId: next.categoryId,
            isTransfer: next.isTransfer,
            recurringRuleId: next.recurringRuleId,
            ...(next.tagIds.length > 0 ? { tags: { connect: next.tagIds.map((id) => ({ id })) } } : {}),
          },
          select: KNOWN_ROW_SELECT,
        });
        known.set(txn.transaction_id, created);
        if (!opts?.recategorizeOnly) newTxnIds.push(created.id);
      }
      result.added++;
    }

    // --- MODIFIED ---
    for (const txn of data.modified) {
      const accountId = linkedByPlaidId.get(txn.account_id)?.financialAccountId;
      if (!accountId) continue;
      const row = await takeKnown(txn);
      if (row) await updateKnown(row, txn, interpret(txn, accountId));
      result.modified++;
    }
  }

  // --- REMOVED ---
  if (removedIds.length > 0) {
    await prisma.transaction.deleteMany({
      where: { plaidTransactionId: { in: removedIds }, householdId: item.householdId },
    });
    result.removed = removedIds.length;
  }

  // ── Balance refresh ─────────────────────────────────────────────────────────
  const balanceResponse = await plaidClient.accountsBalanceGet({
    access_token: item.accessToken,
  });

  for (const acct of balanceResponse.data.accounts) {
    const linked = linkedByPlaidId.get(acct.account_id);
    if (!linked) continue;

    const balances = acct.balances;
    const newCurrent = balances.current ?? null;
    const newAvailable = balances.available ?? null;
    const newLimit = balances.limit ?? null;

    await prisma.plaidLinkedAccount.update({
      where: { id: linked.id },
      data: {
        currentBalance: newCurrent,
        availableBalance: newAvailable,
        creditLimit: newLimit,
      },
    });

    // Keep the linked FinancialAccount balance and credit limit in sync.
    if (linked.financialAccountId && newCurrent !== null) {
      await prisma.financialAccount.update({
        where: { id: linked.financialAccountId },
        data: {
          currentBalance: newCurrent,
          ...(newLimit !== null ? { creditLimit: newLimit } : {}),
        },
      });
      result.balancesUpdated++;
    }
  }

  // ── Liabilities (statement balance, min payment, due date) ──────────────────
  try {
    const liabResp = await plaidClient.liabilitiesGet({ access_token: item.accessToken });
    for (const card of liabResp.data.liabilities.credit ?? []) {
      if (!card.account_id) continue;
      const linked = linkedByPlaidId.get(card.account_id);
      if (!linked?.financialAccountId) continue;
      await prisma.financialAccount.update({
        where: { id: linked.financialAccountId },
        data: {
          lastStatementBalance: card.last_statement_balance ?? null,
          lastStatementDate: plaidDay(card.last_statement_issue_date),
          lastPaymentAmount: card.last_payment_amount ?? null,
          lastPaymentDate: plaidDay(card.last_payment_date),
          minimumPayment: card.minimum_payment_amount ?? null,
          nextPaymentDueDate: plaidDay(card.next_payment_due_date),
          isOverdue: card.is_overdue ?? null,
        },
      });
    }

    for (const loan of liabResp.data.liabilities.mortgage ?? []) {
      const linked = linkedByPlaidId.get(loan.account_id);
      if (!linked?.financialAccountId) continue;
      const origination = plaidDay(loan.origination_date);
      await prisma.financialAccount.update({
        where: { id: linked.financialAccountId },
        data: {
          interestRate: loan.interest_rate?.percentage ?? undefined,
          minimumPayment: loan.next_monthly_payment ?? undefined,
          termMonths: parseLoanTerm(loan.loan_term) ?? monthsBetweenDays(origination, plaidDay(loan.maturity_date)) ?? undefined,
          originationDate: origination ?? undefined,
          lastPaymentAmount: loan.last_payment_amount ?? null,
          lastPaymentDate: plaidDay(loan.last_payment_date),
          nextPaymentDueDate: plaidDay(loan.next_payment_due_date),
        },
      });
    }

    for (const loan of liabResp.data.liabilities.student ?? []) {
      if (!loan.account_id) continue;
      const linked = linkedByPlaidId.get(loan.account_id);
      if (!linked?.financialAccountId) continue;
      const origination = plaidDay(loan.origination_date);
      await prisma.financialAccount.update({
        where: { id: linked.financialAccountId },
        data: {
          interestRate: loan.interest_rate_percentage ?? undefined,
          minimumPayment: loan.minimum_payment_amount ?? undefined,
          // Student loans carry no term, only an expected payoff date.
          termMonths: monthsBetweenDays(origination, plaidDay(loan.expected_payoff_date)) ?? undefined,
          originationDate: origination ?? undefined,
          lastStatementBalance: loan.last_statement_balance ?? null,
          lastStatementDate: plaidDay(loan.last_statement_issue_date),
          lastPaymentAmount: loan.last_payment_amount ?? null,
          lastPaymentDate: plaidDay(loan.last_payment_date),
          nextPaymentDueDate: plaidDay(loan.next_payment_due_date),
          isOverdue: loan.is_overdue ?? null,
        },
      });
    }
  } catch {
    // Liabilities product may not be available for all items (e.g. non-credit
    // accounts or items linked before Liabilities was added). Non-fatal.
  }

  // Persist the cursor and last-synced time (skipped in recategorize mode so
  // the real sync position is not disturbed).
  if (!opts?.recategorizeOnly) {
    await matchTransfers(item.householdId);
    const now = new Date();
    await prisma.plaidItem.update({
      where: { id: plaidItemId },
      data: { cursor, lastSyncedAt: now, lastAttemptAt: now, error: null, errorCode: null, failureCount: 0 },
    });
    // Record a net-worth snapshot now that balances are up to date. Non-fatal:
    // a failed snapshot must not fail the sync.
    try {
      await captureNetWorthSnapshot(item.householdId);
    } catch {
      /* ignore */
    }
    // Fire event-mode notification rules with this sync's outcome. Non-fatal.
    try {
      const { runHouseholdRules } = await import("@/lib/notifications/engine");
      await runHouseholdRules(item.householdId, {
        mode: "event",
        event: { kind: "plaid-sync", plaidItemId, newTransactionIds: newTxnIds },
      });
    } catch (e) {
      console.error("[notifications] post-sync rules failed:", e);
    }
  }

  return result;
}

/**
 * Pair credit-card payment credits with the bank expense that funded them
 * across the last 90 days, so neither side counts as income/spending.
 */
export async function matchTransfers(
  householdId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<TransferPair[]> {
  const since = new Date(Date.now() - 90 * 86_400_000);
  const [accounts, txns] = await Promise.all([
    db.financialAccount.findMany({
      where: { householdId },
      select: { id: true, type: true },
    }),
    db.transaction.findMany({
      // A pair someone took apart stays apart.
      where: { householdId, deletedAt: null, date: { gte: since }, NOT: { editedFields: { has: "isTransfer" } } },
      select: { id: true, type: true, amount: true, date: true, accountId: true, isTransfer: true, transferPeerId: true },
    }),
  ]);

  const ccIds = new Set(accounts.filter((a) => a.type === "CREDIT_CARD").map((a) => a.id));
  const matchable: MatchableTxn[] = txns.map((t) => ({
    id: t.id,
    type: t.type,
    amountCents: toCents(t.amount),
    dateISO: isoDay(t.date),
    accountId: t.accountId,
    isTransfer: t.isTransfer,
    transferPeerId: t.transferPeerId,
  }));

  const pairs = findTransferPairs(matchable, (id) => ccIds.has(id));
  for (const pair of pairs) {
    const writes = [
      db.transaction.update({
        where: { id: pair.expenseId },
        data: { isTransfer: true, transferPeerId: pair.incomeId },
      }),
      db.transaction.update({ where: { id: pair.incomeId }, data: { isTransfer: true } }),
    ];
    if (db === prisma) await prisma.$transaction(writes);
    else for (const write of writes) await write;
  }
  return pairs;
}
