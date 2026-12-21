// Calendar assembly: merges concrete transactions with *virtual* occurrences
// projected from recurring rules, then computes the running cash projection for
// every day in the month grid.

import { prisma } from "@/lib/prisma";
import { toNumber } from "@/lib/money";
import {
  addUTCDays,
  isoDay,
  monthGrid,
  parseISODay,
  toUTCDay,
} from "@/lib/dates";
import { expandVersioned } from "@/lib/recurrence";
import { flattenVersion, versionsInclude } from "@/lib/recurring-versions";
import { projectDailyBalances, type DayProjection, type ProjTxn } from "@/lib/projection";
import { getAccounts } from "@/lib/queries";
import { isEffectiveTransfer } from "@/lib/transfers";
import { eventIsActual } from "@/app/(app)/calendar/calendar-utils";
import type { TxnType, AccountType } from "@/generated/prisma/enums";

export { eventIsActual };

export interface CalendarEvent {
  /** Concrete transaction id, or a synthetic id for a projected occurrence. */
  id: string;
  date: string;
  type: TxnType;
  amount: number;
  description: string;
  note: string | null;
  categoryId: string | null;
  accountId: string | null;
  cleared: boolean;
  /** True when projected from a recurring rule and not yet materialised. */
  isVirtual: boolean;
  /**
   * True for credit-card payment credits - these reduce the CC balance but are
   * not real income (the actual expenses were already recorded as CC purchases).
   * Excluded from monthIncome / filtered totals.
   */
  isTransfer: boolean;
  /**
   * For a transfer, the account type of the paired transaction. Lets the client
   * tell a statement payment (peer is a credit card - real cash leaving the
   * bank) from an internal cash-to-cash move (peer is another cash account).
   */
  transferPeerType: AccountType | null;
  recurringRuleId: string | null;
  plaidTransactionId: string | null;
}

export interface CcDueEvent {
  accountId: string;
  accountName: string;
  color: string;
  statementBalance: number | null;
  minimumPayment: number | null;
  dueDate: string; // ISO day
  isOverdue: boolean | null;
}

export interface DayProjectionDTO {
  iso: string;
  income: number;
  expense: number;
  net: number;
  balance: number;
}

export interface CalendarMonth {
  monthISO: string;
  days: string[];
  eventsByDay: Record<string, CalendarEvent[]>;
  ccDueByDay: Record<string, CcDueEvent[]>;
  projection: DayProjectionDTO[];
  projectionByIso: Record<string, DayProjectionDTO>;
  anchorBalance: number;
  todayISO: string;
  /** Grand total: actual so far plus everything projected through month end. */
  monthIncome: number;
  monthExpense: number;
  /** Actual: cleared transactions dated on or before today. */
  monthIncomeActual: number;
  monthExpenseActual: number;
}

export interface UpcomingItem {
  date: string;
  description: string;
  amount: number;
  type: TxnType;
  categoryId: string | null;
  recurring: boolean;
}

/**
 * A virtual recurring occurrence is suppressed when a real transaction for the
 * same rule landed within this many days of it - bank processing delays mean a
 * payment scheduled for the 7th can post on the 8th, and we don't want to show
 * both the projected and the materialised event.
 */
export const MATCH_WINDOW_MS = 4 * 86_400_000;

/** Timestamps of the real transactions linked to each recurring rule. */
function materialisedDates(rows: { recurringRuleId: string | null; date: Date }[]): Map<string, number[]> {
  const byRule = new Map<string, number[]>();
  for (const { recurringRuleId, date } of rows) {
    if (!recurringRuleId) continue;
    byRule.set(recurringRuleId, [...(byRule.get(recurringRuleId) ?? []), date.getTime()]);
  }
  return byRule;
}

/** True if any of `materialisedTs` falls within the match window of `occ`. */
export function occurrenceIsMatched(occ: Date, materialisedTs: number[] | undefined): boolean {
  if (!materialisedTs) return false;
  const ts = occ.getTime();
  return materialisedTs.some((d) => Math.abs(d - ts) <= MATCH_WINDOW_MS);
}

/**
 * Group events onto their calendar days (restricted to `gridIso`), sum the
 * visible month's real income/expense, and sort each day income-first then by
 * amount descending. Transfers (CC payment credits) are excluded from totals.
 *
 * Two pairs of totals are returned for each of income and expense:
 * - `*Actual`: cleared transactions dated on or before today - what has
 *   genuinely moved so far this month.
 * - `month*`: actual plus everything still projected through month end
 *   (pending transactions and virtual recurring occurrences) - the grand total.
 */
export function groupEventsByDay(
  events: CalendarEvent[],
  gridIso: Set<string>,
  visibleMonth: number,
  todayISO: string,
): {
  eventsByDay: Record<string, CalendarEvent[]>;
  monthIncome: number;
  monthExpense: number;
  monthIncomeActual: number;
  monthExpenseActual: number;
} {
  const eventsByDay: Record<string, CalendarEvent[]> = {};
  let monthIncome = 0;
  let monthExpense = 0;
  let monthIncomeActual = 0;
  let monthExpenseActual = 0;

  for (const e of events) {
    if (!gridIso.has(e.date)) continue;
    (eventsByDay[e.date] ??= []).push(e);
    if (toUTCDay(e.date).getUTCMonth() === visibleMonth && !e.isTransfer) {
      const actual = eventIsActual(e, todayISO);
      if (e.type === "INCOME") {
        monthIncome += e.amount;
        if (actual) monthIncomeActual += e.amount;
      } else if (e.type === "EXPENSE") {
        monthExpense += e.amount;
        if (actual) monthExpenseActual += e.amount;
      }
    }
  }
  for (const list of Object.values(eventsByDay)) {
    list.sort((a, b) => (a.type === b.type ? b.amount - a.amount : a.type === "INCOME" ? -1 : 1));
  }
  return { eventsByDay, monthIncome, monthExpense, monthIncomeActual, monthExpenseActual };
}

/**
 * Whether a credit-card payment-due chip should show. Hidden for past due dates
 * unless the account is explicitly flagged overdue: a past due date with
 * isOverdue !== true usually means the payment was made and Plaid hasn't rolled
 * nextPaymentDueDate forward yet.
 */
export function ccDueIsVisible(
  dueDateISO: string,
  isOverdue: boolean | null,
  todayISO: string,
): boolean {
  if (parseISODay(dueDateISO).getTime() < parseISODay(todayISO).getTime() && isOverdue !== true) {
    return false;
  }
  return true;
}

/**
 * Expected income/expenses in the next `days` days: not-yet-cleared concrete
 * transactions plus projected recurring occurrences. Drives the dashboard's
 * "upcoming" panel.
 */
export async function getUpcoming(
  householdId: string,
  todayISO: string,
  days = 14,
): Promise<UpcomingItem[]> {
  const start = parseISODay(todayISO);
  const end = addUTCDays(start, days);

  const items: UpcomingItem[] = [];

  const accounts = await getAccounts(householdId);
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const pending = await prisma.transaction.findMany({
    where: { householdId, deletedAt: null, cleared: false, date: { gte: start, lte: end } },
  });
  for (const t of pending) {
    const acct = t.accountId ? accountById.get(t.accountId) : null;
    if (isEffectiveTransfer({ type: t.type, isTransfer: t.isTransfer, accountType: acct?.type ?? null })) {
      continue;
    }
    items.push({
      date: isoDay(t.date),
      description: t.description,
      amount: toNumber(t.amount),
      type: t.type,
      categoryId: t.categoryId,
      recurring: !!t.recurringRuleId,
    });
  }

  const rules = await prisma.recurringRule.findMany({
    where: { householdId, archived: false },
    include: versionsInclude,
  });
  // Reach past both ends, so a bill paid a few days early still counts as paid.
  const materialised = materialisedDates(
    await prisma.transaction.findMany({
      where: {
        householdId,
        deletedAt: null,
        recurringRuleId: { not: null },
        date: { gte: new Date(start.getTime() - MATCH_WINDOW_MS), lte: new Date(end.getTime() + MATCH_WINDOW_MS) },
      },
      select: { recurringRuleId: true, date: true },
    }),
  );
  for (const rule of rules) {
    // The account and type are per-version, so the transfer check has to happen
    // per occurrence rather than once for the whole rule.
    for (const { date, version } of expandVersioned(rule.versions, start, end)) {
      const v = flattenVersion(version);
      const ruleAcct = v.accountId ? accountById.get(v.accountId) : null;
      if (isEffectiveTransfer({ type: v.type, isTransfer: false, accountType: ruleAcct?.type ?? null })) {
        continue;
      }
      const iso = isoDay(date);
      if (occurrenceIsMatched(date, materialised.get(rule.id))) continue;
      items.push({
        date: iso,
        description: rule.description,
        amount: v.amount,
        type: v.type,
        categoryId: v.categoryId,
        recurring: true,
      });
    }
  }

  return items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export async function getCalendarMonth(
  householdId: string,
  monthDateISO: string,
  todayISO: string,
): Promise<CalendarMonth> {
  const monthDate = parseISODay(monthDateISO);
  const grid = monthGrid(monthDate);
  const gridStart = grid[0];
  const gridEnd = grid[grid.length - 1];
  const today = parseISODay(todayISO);

  // Projection needs every cash event between the anchor (today) and the window.
  const rangeStart = today.getTime() < gridStart.getTime() ? today : gridStart;
  const rangeEnd = today.getTime() > gridEnd.getTime() ? today : gridEnd;

  const accounts = await getAccounts(householdId);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const anchorBalance = accounts
    .filter((a) => a.includeInCash)
    .reduce((sum, a) => sum + a.currentBalance, 0);

  // Concrete transactions in range.
  const txnRows = await prisma.transaction.findMany({
    where: { householdId, deletedAt: null, date: { gte: rangeStart, lte: rangeEnd } },
    orderBy: { date: "asc" },
    include: { transferPeer: { select: { account: { select: { type: true } } } } },
  });

  const events: CalendarEvent[] = txnRows.map((t) => {
    const acct = t.accountId ? accountById.get(t.accountId) : null;
    return {
      id: t.id,
      date: isoDay(t.date),
      type: t.type,
      amount: toNumber(t.amount),
      description: t.description,
      note: t.note,
      categoryId: t.categoryId,
      accountId: t.accountId,
      cleared: t.cleared,
      isVirtual: false,
      isTransfer: isEffectiveTransfer({
        type: t.type,
        isTransfer: t.isTransfer,
        accountType: acct?.type ?? null,
      }),
      transferPeerType: t.transferPeer?.account?.type ?? null,
      recurringRuleId: t.recurringRuleId,
      plaidTransactionId: t.plaidTransactionId,
    };
  });

  // Track materialised dates per rule with a 4-day proximity window so that
  // a virtual occurrence on (e.g.) the 7th is suppressed when the real payment
  // landed on the 8th - common with bank processing delays.
  const materialisedByRule = materialisedDates(txnRows);
  // Project recurring rules across the range.
  const rules = await prisma.recurringRule.findMany({
    where: { householdId, archived: false },
    include: versionsInclude,
  });
  for (const rule of rules) {
    // Each occurrence carries the version in force on its own date, so a past
    // month keeps the amount and schedule the rule had back then.
    for (const { date: occ, version } of expandVersioned(rule.versions, rangeStart, rangeEnd)) {
      if (occurrenceIsMatched(occ, materialisedByRule.get(rule.id))) continue;
      const v = flattenVersion(version);
      const ruleAcct = v.accountId ? accountById.get(v.accountId) : null;
      const iso = isoDay(occ);
      events.push({
        id: `rule:${rule.id}:${iso}`,
        date: iso,
        type: v.type,
        amount: v.amount,
        description: rule.description,
        note: v.note,
        categoryId: v.categoryId,
        accountId: v.accountId,
        cleared: false,
        isVirtual: true,
        isTransfer: isEffectiveTransfer({
          type: v.type,
          isTransfer: false,
          accountType: ruleAcct?.type ?? null,
        }),
        transferPeerType: null,
        recurringRuleId: rule.id,
        plaidTransactionId: null,
      });
    }
  }

  // Cash-affecting events power the projection line.
  const cashTxns: ProjTxn[] = events
    .filter((e) => e.accountId && accountById.get(e.accountId)?.includeInCash)
    .map((e) => ({ date: e.date, amount: e.amount, type: e.type }));

  const projections: DayProjection[] = projectDailyBalances({
    days: grid,
    anchorDate: today,
    anchorBalance,
    txns: cashTxns,
  });

  const projection: DayProjectionDTO[] = projections.map((p) => ({
    iso: p.iso,
    income: p.income,
    expense: p.expense,
    net: p.net,
    balance: p.balance,
  }));
  const projectionByIso = Object.fromEntries(projection.map((p) => [p.iso, p]));

  // Group events for the visible grid days.
  const gridIso = new Set(grid.map(isoDay));
  const { eventsByDay, monthIncome, monthExpense, monthIncomeActual, monthExpenseActual } = groupEventsByDay(
    events,
    gridIso,
    monthDate.getUTCMonth(),
    isoDay(today),
  );

  // Credit card payment due dates - show on the calendar for any account whose
  // nextPaymentDueDate falls within the visible grid.
  const ccDueByDay: Record<string, CcDueEvent[]> = {};
  for (const acct of accounts) {
    if (!acct.nextPaymentDueDate || !gridIso.has(acct.nextPaymentDueDate)) continue;
    if (!ccDueIsVisible(acct.nextPaymentDueDate, acct.isOverdue, todayISO)) continue;
    (ccDueByDay[acct.nextPaymentDueDate] ??= []).push({
      accountId: acct.id,
      accountName: acct.name,
      color: acct.color,
      statementBalance: acct.lastStatementBalance,
      minimumPayment: acct.minimumPayment,
      dueDate: acct.nextPaymentDueDate,
      isOverdue: acct.isOverdue,
    });
  }

  return {
    monthISO: isoDay(monthDate),
    days: grid.map(isoDay),
    eventsByDay,
    ccDueByDay,
    projection,
    projectionByIso,
    anchorBalance,
    todayISO: isoDay(today),
    monthIncome,
    monthExpense,
    monthIncomeActual,
    monthExpenseActual,
  };
}
