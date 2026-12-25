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
const ONE_OFF_SIMILARITY = 0.2;
const TOTAL_STEP = 500;

// The plan covers tax and healthcare separately, loans usually end before retirement
// and saving stops there.
const TAX_WORDS = /\b(tax|taxes|irs)\b/i;
const HEALTH_WORDS = /\b(health|healthcare|medical|doctor|dental|dentist|pharmacy|vision|hospital)\b/i;
const LOAN_WORDS = /\b(mortgage|loan|loans|car payment|debt)\b/i;
const SAVINGS_WORDS = /\b(savings|investing|investment|investments|retirement)\b/i;
// Dropping rent would make the plan look safer than it is, even in "Rent / Mortgage".
const RENT = /\brent\b/i;
// Property tax carries on in retirement.
const PROPERTY = /\bproperty\b/i;

function excludedReason(categoryName: string): Exclude<SpendingLine["reason"], "one-off"> {
  if (RENT.test(categoryName)) return null;
  if (TAX_WORDS.test(categoryName) && !PROPERTY.test(categoryName)) return "tax";
  if (HEALTH_WORDS.test(categoryName)) return "health";
  if (LOAN_WORDS.test(categoryName)) return "loan";
  if (SAVINGS_WORDS.test(categoryName)) return "savings";
  return null;
}

/** Months since year 0, so that months can be subtracted. */
function monthIndex(isoDate: string): number {
  return Number(isoDate.slice(0, 4)) * 12 + Number(isoDate.slice(5, 7)) - 1;
}

function isOneOff(txn: SpendingTxn, all: SpendingTxn[], annualTotal: number): boolean {
  if (txn.recurring || txn.amount < ONE_OFF_MIN || txn.amount < annualTotal * ONE_OFF_SHARE) return false;
  return !all.some(
    (other) =>
      other.categoryId === txn.categoryId &&
      monthIndex(other.date) !== monthIndex(txn.date) &&
      Math.abs(other.amount - txn.amount) <= txn.amount * ONE_OFF_SIMILARITY,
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
  const lastYear = txns.filter((t) => {
    const age = thisMonth - monthIndex(t.date);
    return age >= 1 && age <= MAX_MONTHS;
  });
  const firstMonth = lastYear.reduce((first, t) => (t.amount > 0 ? Math.min(first, monthIndex(t.date)) : first), thisMonth);
  const months = thisMonth - firstMonth;
  if (months < MIN_MONTHS) return null;

  // A refund that predates the first expense has nothing in the counted months to net off.
  const window = lastYear.filter((t) => monthIndex(t.date) >= firstMonth);
  const annualize = (total: number) => (total * 12) / months;
  const annualTotal = annualize(sumMoney(window.map((t) => t.amount)));

  const lines: SpendingLine[] = [];
  const categories = new Map<string | null, SpendingTxn[]>();
  window.forEach((txn, position) => {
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
  return { months, lines, amount: totalFor(lines, included) };
}

/** Yearly total of the chosen lines, rounded because it is only an estimate. */
export function totalFor(lines: SpendingLine[], includedKeys: Set<string>): number {
  const total = sumMoney(lines.filter((l) => includedKeys.has(l.key)).map((l) => l.annual));
  return Math.round(total / TOTAL_STEP) * TOTAL_STEP;
}
