// The page's headline: the earliest year the household can safely retire.

import { formatUSDWhole } from "@/lib/money";
import { retirementYears, simulateOdds } from "./simulate";
import type { SimInput } from "./types";

export const SAFE_ODDS = 85;
export const CAUTIOUS_ODDS = 95;

const EXTRA_STEP = 25;
const EXTRA_MAX = 20_000;
/** The search stops when the youngest reaches this age. */
const LATEST_AGE = 75;

export interface YearOdds {
  /** The year the last person stops working. */
  year: number;
  shift: number;
  odds: number;
}

export type AnswerState =
  | { kind: "missing"; field: "spending" | "salary" | "people" }
  | { kind: "retired"; odds: number }
  | { kind: "now"; odds: number }
  | { kind: "safe"; year: number; shift: number; odds: number }
  | { kind: "none"; bestYear: number; shift: number; bestOdds: number; extraMonthly: number | null };

export interface PlanAnswer {
  state: AnswerState;
  planned: YearOdds | null;
  /** First year at or above 95; null when none, or when it is the headline year. */
  cautious: YearOdds | null;
  /** startYear through the year the youngest turns 75. */
  years: YearOdds[];
  /** Set only when the planned year isn't safe. */
  extraMonthlyForPlanned: number | null;
}

const unanswered = (state: AnswerState): PlanAnswer => ({
  state,
  planned: null,
  cautious: null,
  years: [],
  extraMonthlyForPlanned: null,
});

export function answerPlan(input: SimInput): PlanAnswer {
  const { people, startYear } = input;
  if (people.length === 0) return unanswered({ kind: "missing", field: "people" });
  if (input.annualSpending <= 0) return unanswered({ kind: "missing", field: "spending" });

  const retireYears = [...retirementYears(input, 0).values()];
  if (retireYears.length === 0) return unanswered({ kind: "missing", field: "salary" });
  const plannedYear = Math.max(...retireYears);
  if (plannedYear <= startYear) return unanswered({ kind: "retired", odds: simulateOdds(input, 0) });

  const at = (year: number): YearOdds => {
    const shift = year - plannedYear;
    return { year, shift, odds: simulateOdds(input, shift) };
  };

  const endYear = Math.max(startYear, Math.max(...people.map((p) => p.birthYear)) + LATEST_AGE);
  const years = Array.from({ length: endYear - startYear + 1 }, (_, i) => at(startYear + i));
  const planned = years.find((y) => y.year === plannedYear) ?? at(plannedYear);
  const safe = years.find((y) => y.odds >= SAFE_ODDS);

  let state: AnswerState;
  if (!safe) {
    // Ties go to the later year: it leaves the most time to save the difference.
    const best = years.reduce((a, b) => (b.odds >= a.odds ? b : a));
    const extraMonthly = extraMonthlyFor(input, best.shift);
    state = { kind: "none", bestYear: best.year, shift: best.shift, bestOdds: best.odds, extraMonthly };
  } else if (safe.year === startYear) {
    state = { kind: "now", odds: safe.odds };
  } else {
    state = { kind: "safe", ...safe };
  }

  const cautious = years.find((y) => y.odds >= CAUTIOUS_ODDS);
  return {
    state,
    planned,
    cautious: cautious && cautious !== safe ? cautious : null,
    years,
    extraMonthlyForPlanned: planned.odds < SAFE_ODDS ? extraMonthlyFor(input, planned.shift) : null,
  };
}

/** A window of `count` years around the one the headline is about. */
export function yearStrip(answer: PlanAnswer, count: number): YearOdds[] {
  const { state, planned, years } = answer;
  const focus =
    state.kind === "safe"
      ? state.year
      : state.kind === "none"
        ? state.bestYear
        : state.kind === "now"
          ? years[0].year
          : planned?.year;
  const index = years.findIndex((y) => y.year === focus);
  const first = Math.max(0, Math.min(index - Math.floor(count / 2), years.length - count));
  return years.slice(first, first + count);
}

export function agesIn(input: SimInput, year: number): { name: string; age: number }[] {
  return input.people.map((p) => ({ name: p.name, age: year - p.birthYear }));
}

/** Rounds down, so odds short of the bar never display as meeting it. */
export function formatOdds(odds: number): string {
  // The nudge keeps 28.999999999999996 from reading as 28.
  return `${Math.floor(odds + 1e-9)}%`;
}

/**
 * The extra monthly saving that makes this year safe, in $25 steps. Null when
 * even $20,000 a month isn't enough.
 */
export function extraMonthlyFor(input: SimInput, shift: number): number | null {
  const isSafe = (extra: number) =>
    simulateOdds({ ...input, extraMonthlySavings: input.extraMonthlySavings + extra }, shift) >= SAFE_ODDS;

  if (isSafe(0)) return 0;
  if (!isSafe(EXTRA_MAX)) return null;

  let short = 0;
  let enough = EXTRA_MAX / EXTRA_STEP;
  while (enough - short > 1) {
    const middle = Math.floor((short + enough) / 2);
    if (isSafe(middle * EXTRA_STEP)) enough = middle;
    else short = middle;
  }
  return enough * EXTRA_STEP;
}

function healthcarePhrase(input: SimInput): string | null {
  if (input.people.length === 0) return null;
  const under65 = input.people.filter((p) => input.startYear - p.birthYear < 65);
  const costs = under65.length > 0 ? under65.map((p) => p.healthcarePre65) : input.people.map((p) => p.healthcareFrom65);
  const low = Math.min(...costs);
  const high = Math.max(...costs);
  const range = low === high ? formatUSDWhole(low) : `${formatUSDWhole(low)} to ${formatUSDWhole(high)}`;
  return `healthcare ${under65.length > 0 ? "before 65 " : ""}at ${range} each`;
}

export function assumptionLine(input: SimInput): string {
  const cut =
    input.ssCutPercent > 0
      ? `Social Security cut ${input.ssCutPercent}% from ${input.ssCutStartYear}`
      : "no Social Security cut";
  const parts = [`${input.expectedReturn}% growth`, healthcarePhrase(input), `and ${cut}`];
  return `Assumes ${parts.filter(Boolean).join(", ")}.`;
}

/**
 * People whose benefit assumes they work until they claim, but who stop sooner
 * and haven't entered the figure for stopping work.
 */
export function stopsBeforeClaiming(input: SimInput, shift: number): string[] {
  const retireYears = retirementYears(input, shift);
  return input.people
    .filter((p) => {
      const retireYear = retireYears.get(p.id);
      return (
        retireYear !== undefined &&
        retireYear < p.birthYear + p.claimAge &&
        p.ssMonthlyAtFra > 0 &&
        (p.ssStopWorkAge === null || p.ssStopWorkMonthly === null)
      );
    })
    .map((p) => p.name);
}
