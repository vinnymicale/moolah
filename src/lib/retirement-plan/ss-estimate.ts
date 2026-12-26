// A first guess at someone's Social Security, for before they have their statement.
//
// Benefit formula and yearly amounts: https://www.ssa.gov/oact/cola/piaformula.html
// and https://www.ssa.gov/oact/cola/cbb.html. They change every year.

import { normalizeMoneyString } from "@/lib/money";
import { fullRetirementMonths } from "./social-security";

interface YearAmounts {
  year: number;
  /** Monthly earnings where the formula's rate drops. */
  bends: [number, number];
  /** Yearly pay above this earns no benefit. */
  maxEarnings: number;
}

const AMOUNTS: YearAmounts[] = [
  { year: 2026, bends: [1_286, 7_749], maxEarnings: 184_500 },
  { year: 2027, bends: [1_340, 8_077], maxEarnings: 192_300 },
];

const FIRST_WORK_AGE = 22;
const COUNTED_YEARS = 35;
/** How much less someone made each year back, next to average pay. SSA's Quick Calculator starts from the same rate. */
const EARLIER_PAY_GROWTH = 0.02;

const amountsFor = (year: number) => AMOUNTS.findLast((a) => a.year <= year) ?? AMOUNTS[0];

/** Monthly benefit at full retirement age, from average monthly earnings. */
export function primaryBenefit(monthlyEarnings: number, year: number): number {
  const [first, second] = amountsFor(year).bends;
  return (
    0.9 * Math.min(monthlyEarnings, first) +
    0.32 * Math.max(Math.min(monthlyEarnings, second) - first, 0) +
    0.15 * Math.max(monthlyEarnings - second, 0)
  );
}

/**
 * The monthly benefit at full retirement age, in today's dollars, for someone who
 * works from 22 until then. Null without a salary, which says nothing about past pay.
 */
export function estimateBenefit(birthYear: number, salary: number, thisYear: number): number | null {
  if (!Number.isInteger(birthYear) || birthYear < 1900 || birthYear > thisYear || !(salary > 0)) return null;
  const { maxEarnings } = amountsFor(thisYear);
  const fullAge = Math.floor(fullRetirementMonths(birthYear) / 12);
  const earnings = Array.from({ length: fullAge - FIRST_WORK_AGE }, (_, i) => {
    const yearsAgo = Math.max(thisYear - (birthYear + FIRST_WORK_AGE + i), 0);
    return Math.min(salary / (1 + EARLIER_PAY_GROWTH) ** yearsAgo, maxEarnings);
  });
  const best = earnings.sort((a, b) => b - a).slice(0, COUNTED_YEARS);
  const average = best.reduce((sum, pay) => sum + pay, 0) / (COUNTED_YEARS * 12);
  return Math.round(primaryBenefit(average, thisYear) / 10) * 10;
}

/** The fields of a person form that the estimate reads and fills in, as typed. */
export interface EstimateFields {
  birthYear: string;
  salary: string;
  ssMonthlyAtFra: string;
}

export function estimateFrom({ birthYear, salary }: EstimateFields, thisYear: number): number | null {
  return estimateBenefit(Number(birthYear), normalizeMoneyString(salary) ?? 0, thisYear);
}

/** Applies a change, keeping the benefit on the estimate until someone enters their own. */
export function withEstimate<T extends EstimateFields>(prev: T, patch: Partial<T>, thisYear: number): T {
  const next = { ...prev, ...patch };
  if (patch.ssMonthlyAtFra !== undefined) return next;
  const typed = prev.ssMonthlyAtFra.trim();
  if (typed !== "" && typed !== String(estimateFrom(prev, thisYear))) return next;
  return { ...next, ssMonthlyAtFra: String(estimateFrom(next, thisYear) ?? "") };
}
