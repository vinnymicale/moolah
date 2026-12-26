import { monthLabel, parseISODay } from "../dates";
import { sumMoney } from "../money";

export interface SpendingTxn {
  date: string;
  /** Positive is money spent, negative is a refund. */
  amount: number;
  description: string;
  categoryId: string | null;
  categoryName: string;
  recurring: boolean;
}

export interface SpendingLine {
  key: string;
  label: string;
  annual: number;
  included: boolean;
  reason: "tax" | "health" | "loan" | "savings" | "one-off" | null;
}

export interface SpendingSuggestion {
  months: number;
  lines: SpendingLine[];
  /** Total of the included lines. */
  amount: number;
}

const MAX_MONTHS = 12;
const MIN_MONTHS = 6;
const ONE_OFF_MIN = 1000;
const ONE_OFF_SHARE = 0.03;
const ONE_OFF_REPEAT = 0.5;
const QUIET_MONTH_SHARE = 0.25;
/** Totals are rounded to this, because they are only estimates. */
export const TOTAL_STEP = 500;

// The plan covers tax and healthcare separately, loans usually end before retirement
// and saving stops there.
const TAX_WORDS = /\b(tax|taxes|irs)\b/i;
const HEALTH_WORDS = /\b(health|healthcare|medical|doctor|dental|dentist|pharmacy|vision|hospital)\b/i;
const LOAN_WORDS = /\b(mortgage|loan|loans|car payment|debt)\b/i;
const SAVINGS_WORDS = /\b(savings|investing|investment|investments|retirement)\b/i;
// Dropping rent would make the plan look safer than it is, even in "Rent / Mortgage".
const RENT = /\brent\b/i;
// Property tax carries on in retirement.
const PROPERTY_TAX = /\bproperty tax(es)?\b/i;
// Often paid once a year, so a single large payment is normal.
const PAID_YEARLY = /\b(property tax(es)?|insurance)\b/i;

function excludedReason(categoryName: string): Exclude<SpendingLine["reason"], "one-off"> {
  if (RENT.test(categoryName) || PROPERTY_TAX.test(categoryName)) return null;
  if (TAX_WORDS.test(categoryName)) return "tax";
  if (HEALTH_WORDS.test(categoryName)) return "health";
  if (LOAN_WORDS.test(categoryName)) return "loan";
  if (SAVINGS_WORDS.test(categoryName)) return "savings";
  return null;
}

/** Includes "Rent / Mortgage", which counts as rent but can hold a loan too. */
export function mayHoldLoan({ label }: SpendingLine): boolean {
  return LOAN_WORDS.test(label);
}

/** Months since year 0, so that months can be subtracted. */
function monthIndex(isoDate: string): number {
  return Number(isoDate.slice(0, 4)) * 12 + Number(isoDate.slice(5, 7)) - 1;
}

/** Drops each refund together with an equal earlier charge: that money was never spent. */
function withoutRefundedCharges(txns: SpendingTxn[]): SpendingTxn[] {
  const inOrder = [...txns].sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
  const unmatched = new Map<string, SpendingTxn[]>();
  const cancelled = new Set<SpendingTxn>();
  for (const txn of inOrder) {
    const key = JSON.stringify([txn.categoryId, Math.abs(txn.amount)]);
    const charges = unmatched.get(key) ?? [];
    if (txn.amount > 0) {
      unmatched.set(key, [...charges, txn]);
      continue;
    }
    const charge = charges.pop();
    if (charge) cancelled.add(charge).add(txn);
  }
  return txns.filter((t) => !cancelled.has(t));
}

/**
 * Months with enough spending to be a full record. A stray charge or a broken bank
 * connection leaves a near-empty month that would drag the average down.
 */
function completeMonths(txns: SpendingTxn[]): Set<number> {
  const spent = new Map<number, number>();
  for (const t of txns) {
    if (t.amount <= 0) continue;
    const month = monthIndex(t.date);
    spent.set(month, sumMoney([spent.get(month) ?? 0, t.amount]));
  }
  const sorted = [...spent.values()].sort((a, b) => a - b);
  // An upper-quartile month rather than the median: an account with a longer history than
  // the main one can make most months light.
  const full = sorted[Math.floor((sorted.length - 1) * 0.75)];
  return new Set([...spent].filter(([, total]) => total >= full * QUIET_MONTH_SHARE).map(([month]) => month));
}

function isLarge(amount: number, annualTotal: number): boolean {
  return amount >= ONE_OFF_MIN && amount >= annualTotal * ONE_OFF_SHARE;
}

function isOneOff(txn: SpendingTxn, all: SpendingTxn[], annualTotal: number): boolean {
  if (txn.recurring || !isLarge(txn.amount, annualTotal) || PAID_YEARLY.test(txn.categoryName)) return false;
  return !all.some(
    (other) =>
      other.categoryId === txn.categoryId &&
      monthIndex(other.date) !== monthIndex(txn.date) &&
      other.amount >= txn.amount * ONE_OFF_REPEAT,
  );
}

function oneOffLine(txn: SpendingTxn, position: number): SpendingLine {
  const date = parseISODay(txn.date);
  return {
    key: `one-off:${txn.date}:${position}`,
    label: `${txn.description} (${monthLabel(date).slice(0, 3)} ${date.getUTCFullYear()})`,
    annual: txn.amount,
    included: false,
    reason: "one-off",
  };
}

export function suggestSpending(txns: SpendingTxn[], todayISO: string): SpendingSuggestion | null {
  const thisMonth = monthIndex(todayISO);
  const lastYear = withoutRefundedCharges(txns).filter((t) => {
    const age = thisMonth - monthIndex(t.date);
    return age >= 1 && age <= MAX_MONTHS;
  });
  const counted = completeMonths(lastYear);
  const months = counted.size;
  if (months < MIN_MONTHS) return null;

  const window = lastYear.filter((t) => counted.has(monthIndex(t.date)));
  const annualize = (total: number) => (total * 12) / months;
  const annualTotal = annualize(sumMoney(window.map((t) => t.amount)));

  const lines: SpendingLine[] = [];
  const categories = new Map<string | null, SpendingTxn[]>();
  window.forEach((txn, position) => {
    // A refund this large belongs to a purchase we cannot see, not to everyday spending.
    if (isLarge(-txn.amount, annualTotal)) return;
    if (isOneOff(txn, window, annualTotal)) {
      lines.push(oneOffLine(txn, position));
      return;
    }
    const group = categories.get(txn.categoryId);
    if (group) group.push(txn);
    else categories.set(txn.categoryId, [txn]);
  });

  for (const [categoryId, group] of categories) {
    const total = sumMoney(group.map((t) => t.amount));
    if (total <= 0) continue;
    const label = categoryId === null ? "Uncategorized" : group[0].categoryName;
    const reason = excludedReason(label);
    lines.push({ key: `category:${categoryId ?? ""}`, label, annual: annualize(total), included: reason === null, reason });
  }
  lines.sort((a, b) => b.annual - a.annual);

  const included = new Set(lines.filter((l) => l.included).map((l) => l.key));
  const amount = totalFor(lines, included);
  return amount === 0 ? null : { months, lines, amount };
}

/** Yearly total of the chosen lines, rounded because it is only an estimate. */
export function totalFor(lines: SpendingLine[], includedKeys: Set<string>): number {
  const total = sumMoney(lines.filter((l) => includedKeys.has(l.key)).map((l) => l.annual));
  return Math.round(total / TOTAL_STEP) * TOTAL_STEP;
}

/** The suggestion with loan payments counted, for a plan that has no dated cost covering them yet. */
export function withLoans({ lines }: SpendingSuggestion): number {
  const counted = lines.filter((l) => l.included || l.reason === "loan");
  return totalFor(lines, new Set(counted.map((l) => l.key)));
}
