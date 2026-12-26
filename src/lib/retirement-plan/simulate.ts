// Runs a household's plan through many random markets. The server calls this for
// the first answer and the browser reruns it as controls move, so it stays pure.

import { federalIncomeTax } from "@/lib/tax-brackets";
import { annualSocialSecurity } from "./social-security";
import type { SimInput, SimItem, SimPerson } from "./types";

export const PATHS = 5000;

const MAX_YEARS = 100;
// Fixed, so the same plan always gives the same odds and scenarios differ only by their inputs.
const SEED = 20261225;
const PAYROLL_TAX = 0.0765;
const MEDICARE_AGE = 65;

/**
 * Someone with no pay who either has a planned year still ahead or a partner
 * still earning. They are never counted as working or retired.
 */
export function isAtHome(input: SimInput, person: SimPerson): boolean {
  if (person.salary > 0) return false;
  const stillAhead = (p: SimPerson) => p.birthYear + p.retireAge > input.startYear;
  return stillAhead(person) || input.people.some((p) => p.id !== person.id && p.salary > 0 && stillAhead(p));
}

export function lastYear(input: SimInput): number {
  const living = input.people.filter((p) => p.id !== input.death?.personId);
  return Math.max(...living.map((p) => p.birthYear)) + input.planToAge - 1;
}

export function retirementYears(input: SimInput, shift: number): Map<string, number> {
  const { startYear, people } = input;
  const years = new Map<string, number>();
  for (const person of people) {
    if (isAtHome(input, person)) continue;
    const planned = person.birthYear + person.retireAge;
    years.set(person.id, planned <= startYear ? planned : Math.max(startYear, planned + shift));
  }
  return years;
}

/** What a dated item is worth in one year, in today's dollars. */
function itemAmount(input: SimInput, item: SimItem, retireYears: Map<string, number>, year: number): number {
  if (!item.enabled) return 0;
  const person = input.people.find((p) => p.id === item.personId);
  if (item.personId !== null && !person) return 0;

  let start: number | undefined;
  if (item.start.type === "year") start = item.start.year;
  else if (person && item.start.type === "age") start = person.birthYear + item.start.age;
  else if (person) {
    // Someone at home has no retirement year, but one already behind them still dates their pension.
    const planned = person.birthYear + person.retireAge;
    start = retireYears.get(person.id) ?? (planned <= input.startYear ? planned : undefined);
  }
  if (start === undefined || year < start) return 0;

  if (item.end.type === "year" && year > item.end.year) return 0;
  if (item.end.type === "years" && year >= start + item.end.count) return 0;

  // A one-off arrives whole, however little of the first year is left.
  const oneYear =
    (item.end.type === "years" && item.end.count === 1) || (item.end.type === "year" && item.end.year === start);
  const amount = year === input.startYear && !oneYear ? item.annualAmount * input.firstYearFraction : item.annualAmount;

  if (item.inflationLinked) return amount;
  return amount / (1 + input.inflationRate / 100) ** (year - Math.max(start, input.startYear));
}

/** The year's change to savings, and the part of it that lands in owners' own accounts. */
function cashFlow(input: SimInput, retireYears: Map<string, number>, year: number): { flow: number; locked: number } {
  const { startYear, partnerCoverage, death } = input;
  const lostId = death && year >= death.year ? death.personId : null;
  const people = input.people.filter((p) => p.id !== lostId);
  const index = year - startYear;
  const fraction = index === 0 ? input.firstYearFraction : 1;

  const earners = people.filter((p) => (retireYears.get(p.id) ?? -Infinity) > year);
  const retired = people.filter((p) => (retireYears.get(p.id) ?? Infinity) <= year);
  // Until someone retires, pay is assumed to cover spending. A death ends that too.
  const drawing = retired.length > 0 || lostId !== null;

  // What comes out of the household's own pocket, and what employers add on top.
  let saved = 0;
  let employer = 0;
  let own = 0;
  if (!input.stopContributing) {
    for (const p of drawing ? earners : people) {
      saved += p.ownContributions[index] ?? 0;
      own += p.ownContributions[index] ?? 0;
      employer += p.employerContributions[index] ?? 0;
    }
    if (!drawing || earners.length > 0) {
      saved += (input.jointContributions[index] ?? 0) + input.extraMonthlySavings * 12 * fraction;
    }
  }
  // Dipping into savings can cancel the household's own money, never the employer's.
  saved = Math.max(0, saved);
  const contributions = saved + employer;
  const locked = employer + Math.min(saved, own);

  let itemIncome = 0;
  let itemCosts = 0;
  for (const item of input.items) {
    if (!drawing && !item.affectsSavings) continue;
    if (lostId !== null && item.personId === lostId) continue;
    const amount = itemAmount(input, item, retireYears, year);
    if (item.kind === "income") itemIncome += amount;
    else itemCosts += amount;
  }
  if (!drawing) return { flow: contributions + itemIncome - itemCosts, locked };

  // At-home partners only need their own cover once no one's job can provide it.
  const needingCare = earners.length > 0 ? retired : people;
  let healthcare = 0;
  for (const p of needingCare) {
    if (year >= p.birthYear + MEDICARE_AGE) healthcare += p.healthcareFrom65;
    else if (!partnerCoverage || earners.length === 0) healthcare += p.healthcarePre65;
  }
  healthcare *= (1 + input.healthcareGrowth / 100) ** index;

  const spending = input.annualSpending * (lostId === null ? 1 : input.survivorSpendingPercent / 100);
  const filingStatus = lostId === null ? input.filingStatus : "SINGLE";
  const need =
    (spending + healthcare) * fraction +
    itemCosts -
    takeHomePay({ ...input, filingStatus }, earners, index, fraction, saved) -
    annualSocialSecurity(input, retireYears, year) * fraction -
    itemIncome;

  if (need > 0) return { flow: contributions - need * (1 + input.taxAllowancePercent / 100), locked };
  // Spare pay is assumed spent, but a windfall or other dated income is kept.
  return { flow: contributions + Math.min(-need, itemIncome), locked };
}

/**
 * Pay left after savings and tax. In the first year the contributions already
 * cover only the months left, so pay and tax are prorated around them.
 */
function takeHomePay(input: SimInput, earners: SimPerson[], index: number, fraction: number, saved: number): number {
  if (earners.length === 0) return 0;

  const pay = earners.map((p) => ({
    salary: p.salary * (1 + p.salaryGrowthRate / 100) ** index,
    pretax: input.stopContributing ? 0 : (p.pretaxContributions[index] ?? 0),
  }));
  const salary = pay.reduce((sum, p) => sum + p.salary, 0);
  // No months left means nothing was paid in, so avoid dividing zero by zero.
  const taxable = pay.map((p) => p.salary - p.pretax / (fraction || 1));
  // Only a joint return pools the household's pay. Everyone else files their own.
  const returns = input.filingStatus === "MARRIED_JOINT" ? [taxable.reduce((sum, v) => sum + v, 0)] : taxable;
  const tax = returns.reduce(
    (sum, grossIncome) =>
      sum + federalIncomeTax({ grossIncome, filingStatus: input.filingStatus, year: input.startYear }),
    0,
  );
  return (salary * (1 - PAYROLL_TAX) - tax) * fraction - saved;
}

function yearlyFlows(input: SimInput, shift: number) {
  const retireYears = retirementYears(input, shift);
  const count = input.people.length === 0 ? 0 : Math.max(0, lastYear(input) - input.startYear + 1);
  return Array.from({ length: count }, (_, i) => cashFlow(input, retireYears, input.startYear + i));
}

export function yearlyCashFlows(input: SimInput, shift: number): number[] {
  return yearlyFlows(input, shift).map((y) => y.flow);
}

/** Each year's flow without owners' own and employer contributions, which are locked away. */
export function yearlySpendableFlows(input: SimInput, shift: number): number[] {
  return yearlyFlows(input, shift).map((y) => y.flow - y.locked);
}

let draws: Float64Array | undefined;

/** Standard normal draws, one row of MAX_YEARS per path. */
function normalDraws(): Float64Array {
  if (draws) return draws;

  let state = SEED;
  const uniform = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  draws = new Float64Array(PATHS * MAX_YEARS);
  for (let i = 0; i < draws.length; i += 2) {
    // Box-Muller. 1 - u keeps the logarithm away from zero.
    const radius = Math.sqrt(-2 * Math.log(1 - uniform()));
    const angle = 2 * Math.PI * uniform();
    draws[i] = radius * Math.cos(angle);
    draws[i + 1] = radius * Math.sin(angle);
  }
  return draws;
}

let cachedGrowth: { key: string; factors: Float64Array } | undefined;

/** Yearly growth multipliers, laid out like the draws. Only market settings change them. */
function growthFactors(input: SimInput): Float64Array {
  const { expectedReturn, inflationRate, volatility, firstYearFraction } = input;
  const key = [expectedReturn, inflationRate, volatility, firstYearFraction].join();
  if (cachedGrowth?.key === key) return cachedGrowth.factors;

  const z = normalDraws();
  const drift = Math.log((1 + expectedReturn / 100) / (1 + inflationRate / 100));
  const spread = volatility / 100;
  const factors = new Float64Array(z.length);
  for (let i = 0; i < factors.length; i++) {
    const f = i % MAX_YEARS === 0 ? firstYearFraction : 1;
    factors[i] = Math.exp(f * drift + spread * Math.sqrt(f) * z[i]);
  }
  cachedGrowth = { key, factors };
  return factors;
}

/**
 * Withdrawals come out before growth, contributions land after it. Negative means
 * the money ran out, with a cent of slack so rounding can't fail an exact plan.
 */
function nextBalance(balance: number, flow: number, growth: number): number {
  if (flow >= 0) return balance * growth + flow;
  const left = balance + flow;
  return left < -0.01 ? -1 : Math.max(0, left) * growth;
}

/** Percent of markets in which the money lasts. */
export function simulateOdds(input: SimInput, shift: number): number {
  const flows = yearlyCashFlows(input, shift);
  const growth = growthFactors(input);
  let lasted = 0;
  for (let path = 0; path < PATHS; path++) {
    let balance = input.startingBalance;
    for (let t = 0; t < flows.length && balance >= 0; t++) {
      balance = nextBalance(balance, flows[t], growth[path * MAX_YEARS + (t % MAX_YEARS)]);
    }
    if (balance >= 0) lasted++;
  }
  return (lasted / PATHS) * 100;
}

export interface BandPoint {
  year: number;
  p10: number;
  p50: number;
  p90: number;
}

/** End-of-year balances across the markets. A market that ran out stays at zero. */
export function simulateBands(input: SimInput, shift: number): BandPoint[] {
  const flows = yearlyCashFlows(input, shift);
  const growth = growthFactors(input);
  const balances = new Float64Array(PATHS).fill(input.startingBalance);
  const failed = new Uint8Array(PATHS);
  const sorted = new Float64Array(PATHS);
  const percentile = (q: number) => sorted[Math.round(q * (PATHS - 1))];

  return flows.map((flow, t) => {
    for (let path = 0; path < PATHS; path++) {
      if (failed[path]) continue;
      const next = nextBalance(balances[path], flow, growth[path * MAX_YEARS + (t % MAX_YEARS)]);
      if (next < 0) failed[path] = 1;
      balances[path] = Math.max(0, next);
    }
    sorted.set(balances);
    sorted.sort();
    return { year: input.startYear + t, p10: percentile(0.1), p50: percentile(0.5), p90: percentile(0.9) };
  });
}
