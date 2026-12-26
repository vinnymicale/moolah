// The words around the retirement answer, kept apart from the components so they can be tested.

import { formatUSDWhole } from "@/lib/money";
import {
  agesIn,
  formatOdds,
  shownShift,
  type AnswerState,
  type PlanAnswer,
  type YearOdds,
} from "@/lib/retirement-plan/answer";
import type { EarlyAccess } from "@/lib/retirement-plan/early-access";
import { PLAN_DEFAULTS, type SimInput } from "@/lib/retirement-plan/types";

const MISSING: Record<Extract<AnswerState, { kind: "missing" }>["field"], string> = {
  spending: "your yearly spending",
  salary: "a salary",
  people: "a person",
};

export function joinWithAnd(parts: string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export function headline(state: AnswerState, people: number, planToAge: number = PLAN_DEFAULTS.planToAge): string {
  switch (state.kind) {
    case "missing":
      return `Add ${MISSING[state.field]} to see when you can retire`;
    case "retired":
      return `Your money lasts to ${planToAge} in ${formatOdds(state.odds)} of simulated markets`;
    case "now":
      return "You could retire now";
    case "none":
      return "Not there yet";
    case "safe": {
      const who = people > 2 ? "all " : people === 2 ? "both " : "";
      return `You can ${who}retire in ${state.year}`;
    }
  }
}

export function agesText(ages: number[]): string {
  return `${ages.length === 1 ? "age" : "ages"} ${joinWithAnd(ages.map(String))}`;
}

/** The plan's own answer in one line, to read beside a scenario's. */
export function planLine(input: SimInput, { state }: PlanAnswer): string {
  const text = headline(state, input.people.length, input.planToAge);
  let odds = "";
  if (state.kind === "safe" || state.kind === "now") odds = `, ${formatOdds(state.odds)}`;
  if (state.kind === "none") odds = `, ${formatOdds(state.bestOdds)} at best`;
  return `Your plan: ${text[0].toLowerCase()}${text.slice(1)}${odds}.`;
}

/** The lines under the headline, most important first. A picked year takes over the first line. */
export function detailLines(
  input: SimInput,
  answer: PlanAnswer,
  picked: YearOdds | null = null,
  isScenario = false,
): string[] {
  const { state, planned, cautious, extraMonthlyForPlanned } = answer;
  const ages = (year: number) => agesText(agesIn(input, year).map((p) => p.age));
  const sentence = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}.`;

  if (state.kind === "missing") return [];
  // The headline already gives the odds.
  if (state.kind === "retired") return [sentence(ages(input.startYear))];

  const lasts = (odds: number) => `The money lasts to ${input.planToAge} in ${formatOdds(odds)} of simulated markets.`;
  const lines: string[] = [];
  if (picked) lines.push(`If you retire in ${picked.year}: ${ages(picked.year)}. ${lasts(picked.odds)}`);
  if (state.kind === "none") {
    if (!picked) {
      lines.push(
        `The best odds are ${formatOdds(state.bestOdds)}, retiring in ${state.bestYear} at ${ages(state.bestYear)}.`,
      );
    }
    // "What would help" already gives the amount for the planned year.
    const alreadySaid = planned?.year === state.bestYear && extraMonthlyForPlanned !== null;
    if (state.extraMonthly !== null && !alreadySaid) {
      lines.push(`Saving about ${formatUSDWhole(state.extraMonthly)} more a month would make ${state.bestYear} safe.`);
    }
  } else if (!picked) {
    const year = state.kind === "safe" ? state.year : input.startYear;
    lines.push(`${sentence(ages(year))} ${lasts(state.odds)}`);
  }
  if (planned) {
    lines.push(
      isScenario
        ? `Retiring in ${planned.year}, at the ages set here: ${formatOdds(planned.odds)}.`
        : `Your plan is ${planned.year}: ${formatOdds(planned.odds)}.`,
    );
  }
  if (cautious) lines.push(`More cautious: ${cautious.year}, ${formatOdds(cautious.odds)}`);
  return lines;
}

/**
 * The retirement the chart and warnings describe: the headline year, or the
 * one with the best odds when no year is safe. Null when there is no answer.
 */
export function shownRetirement(input: SimInput, answer: PlanAnswer): { year: number | null; shift: number } | null {
  const { state } = answer;
  const shift = shownShift(answer);
  if (shift === null) return null;
  if (state.kind === "safe") return { year: state.year, shift };
  if (state.kind === "now") return { year: input.startYear, shift };
  if (state.kind === "none") return { year: state.bestYear, shift };
  return { year: null, shift };
}

/** `year` is given when the headline doesn't already name it. */
export function earlyAccessText({ gap }: EarlyAccess, year: number | null = null): string {
  return `${year === null ? "You" : `If you retire in ${year}, you`}'d need about ${formatUSDWhole(gap)} before 59 1/2 that these accounts can't reach without a penalty. This is a rough check. Payments under rule 72(t) are one way around it.`;
}

export function stopWorkText(names: string[], year: number | null = null): string {
  return `${year === null ? "" : `If you retire in ${year}, `}Social Security for ${joinWithAnd(names)} assumes work continues until claiming. Enter the lower figure from ssa.gov for a more accurate year.`;
}

/**
 * Says who counts as retired although they still have a salary, because they've
 * reached the age set for them. People only the scenario retires are told apart,
 * since changing their age under People wouldn't help. The "people" text stops
 * before that word, so it can be a link.
 */
export function countedRetiredNotices(input: SimInput, plan: SimInput): { text: string; fix: "people" | "scenario" }[] {
  const reached = ({ people, startYear }: SimInput) =>
    people.filter((p) => p.salary > 0 && p.birthYear + p.retireAge <= startYear);
  const shown = reached(input);
  const planned = reached(plan).filter((p) => shown.some((s) => s.id === p.id));
  const tried = shown.filter((s) => !planned.some((p) => p.id === s.id));

  const groups = [
    { fix: "people" as const, counter: "The plan", people: planned },
    { fix: "scenario" as const, counter: "This scenario", people: tried },
  ];
  return groups
    .filter((group) => group.people.length > 0)
    .map(({ fix, counter, people }) => {
      const several = people.length > 1;
      const names = joinWithAnd(people.map((p) => p.name));
      const ages = joinWithAnd(people.map((p) => String(p.retireAge)));
      const why = `${counter} counts ${names} as retired, because they've reached the retirement ${several ? "ages" : "age"} set for them (${ages}).`;
      const change =
        fix === "people"
          ? `Change ${several ? "them" : "it"} under`
          : `Choose ${several ? "later ages" : "a later age"} in the scenario.`;
      return { fix, text: `${why} Still working? ${change}` };
    });
}

export const CAPPED_TEXT = "Some contributions are over the IRS limit, so the plan counts only the allowed amount.";
