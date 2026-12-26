// The page's headline: the earliest year the household can safely retire.

import { formatUSDWhole } from "@/lib/money";
import { lastYear, retirementYears, simulateOdds } from "./simulate";
import { fullRetirementMonths } from "./social-security";
import { buildLanes } from "./timeline";
import type { SimInput } from "./types";

export const SAFE_ODDS = 85;
export const CAUTIOUS_ODDS = 95;

const EXTRA_STEP = 25;
/** The amounts tried, smallest first: steps of $250 to $5,000, then $1,000 to $20,000. */
const EXTRA_TRIES = [
  ...Array.from({ length: 20 }, (_, i) => (i + 1) * 250),
  ...Array.from({ length: 15 }, (_, i) => (i + 6) * 1000),
];
/** Years run to the youngest reaching this age, or to the planned year if later. */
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
  /** startYear through the later of the youngest turning 75 and the planned year, never past the plan's end. */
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

  // A year past the end of the plan has no retired years to test, so it would score 100%.
  const finalYear = lastYear(input);
  const youngestLimit = Math.max(...people.map((p) => p.birthYear)) + LATEST_AGE;
  const endYear = Math.min(finalYear, Math.max(youngestLimit, plannedYear));
  if (endYear < startYear) return unanswered({ kind: "retired", odds: simulateOdds(input, 0) });

  const years = Array.from({ length: endYear - startYear + 1 }, (_, i) => at(startYear + i));
  const planned = years.find((y) => y.year === plannedYear) ?? null;
  const safe = years.find((y) => y.odds >= SAFE_ODDS);

  let state: AnswerState;
  let bestExtra: { shift: number; extraMonthly: number | null } | null = null;
  if (!safe) {
    // Ties go to the later year: it leaves the most time to save the difference.
    const best = years.reduce((a, b) => (b.odds >= a.odds ? b : a));
    const extraMonthly = extraMonthlyFor(input, best.shift);
    bestExtra = { shift: best.shift, extraMonthly };
    state = { kind: "none", bestYear: best.year, shift: best.shift, bestOdds: best.odds, extraMonthly };
  } else if (safe.year === startYear) {
    state = { kind: "now", odds: safe.odds };
  } else {
    state = { kind: "safe", ...safe };
  }

  let extraMonthlyForPlanned: number | null = null;
  if (planned && planned.odds < SAFE_ODDS) {
    // The search is the slow part, so don't repeat it for the same year.
    extraMonthlyForPlanned =
      bestExtra?.shift === planned.shift ? bestExtra.extraMonthly : extraMonthlyFor(input, planned.shift);
  }

  const cautious = years.find((y) => y.odds >= CAUTIOUS_ODDS);
  return {
    state,
    planned,
    cautious: cautious && cautious !== safe ? cautious : null,
    years,
    extraMonthlyForPlanned,
  };
}

/** How far the year on show is from the planned one, or null when there is no answer to draw. */
export function shownShift({ state, years }: PlanAnswer): number | null {
  if (state.kind === "missing") return null;
  if (state.kind === "safe" || state.kind === "none") return state.shift;
  if (state.kind === "now") return years[0].shift;
  return 0;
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
 * The first extra monthly saving, to the next $25, that makes this year safe.
 * Null when no step up to $20,000 does. More isn't always better: once a working
 * partner's pay can't cover the saving, the odds fall again.
 */
export function extraMonthlyFor(input: SimInput, shift: number): number | null {
  const isSafe = (extra: number) =>
    simulateOdds({ ...input, extraMonthlySavings: input.extraMonthlySavings + extra }, shift) >= SAFE_ODDS;

  if (isSafe(0)) return 0;
  const step = EXTRA_TRIES.findIndex(isSafe);
  if (step === -1) return null;

  let short = (EXTRA_TRIES[step - 1] ?? 0) / EXTRA_STEP;
  let enough = EXTRA_TRIES[step] / EXTRA_STEP;
  while (enough - short > 1) {
    const middle = Math.floor((short + enough) / 2);
    if (isSafe(middle * EXTRA_STEP)) enough = middle;
    else short = middle;
  }
  return enough * EXTRA_STEP;
}

function healthcarePhrase(input: SimInput, shift: number): string | null {
  if (input.people.length === 0) return null;
  // The timeline's gaps are the years the simulation charges the before-65 cost.
  const gaps = new Set(
    buildLanes(input, shift)
      .filter((lanes) => lanes.cover.some((s) => s.kind === "gap"))
      .map((lanes) => lanes.personId),
  );
  const under65 = input.people.filter((p) => gaps.has(p.id));
  const costs = under65.length > 0 ? under65.map((p) => p.healthcarePre65) : input.people.map((p) => p.healthcareFrom65);
  const low = Math.min(...costs);
  const high = Math.max(...costs);
  const range = low === high ? formatUSDWhole(low) : `${formatUSDWhole(low)} to ${formatUSDWhole(high)}`;
  return `healthcare ${under65.length > 0 ? "before 65 " : ""}at ${range} each`;
}

/** `shift` is the year being shown: it decides who pays for healthcare before 65. */
export function assumptionLine(input: SimInput, shift = 0): string {
  const cut =
    input.ssCutPercent > 0
      ? `Social Security cut ${input.ssCutPercent}% from ${input.ssCutStartYear}`
      : "no Social Security cut";
  const parts = [`${input.expectedReturn}% growth`, healthcarePhrase(input, shift), `and ${cut}`];
  return `Assumes ${parts.filter(Boolean).join(", ")}.`;
}

/**
 * People whose benefit assumes they work until they claim, but who stop before
 * claiming and before full retirement age, and haven't entered the figure for stopping work.
 */
export function stopsBeforeClaiming(input: SimInput, shift: number): string[] {
  const retireYears = retirementYears(input, shift);
  return input.people
    .filter((p) => {
      const retireYear = retireYears.get(p.id);
      return (
        retireYear !== undefined &&
        retireYear < p.birthYear + p.claimAge &&
        (retireYear - p.birthYear) * 12 < fullRetirementMonths(p.birthYear) &&
        p.ssMonthlyAtFra > 0 &&
        (p.ssStopWorkAge === null || p.ssStopWorkMonthly === null)
      );
    })
    .map((p) => p.name);
}
