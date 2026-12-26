// Who is working, covered or uncovered in each year, for the picture under the plan.

import { isAtHome, retirementYears } from "./simulate";
import { benefitAtFra } from "./social-security";
import type { SimInput, SimPerson } from "./types";

export type SegmentKind =
  "working" | "not-working" | "covered" | "gap" | "medicare" | "social-security";
export interface Segment {
  kind: SegmentKind;
  from: number;
  to: number; // exclusive
  label: string;
}
export interface PersonLanes {
  personId: string;
  name: string;
  cover: Segment[];
  income: Segment[];
}

const MEDICARE_AGE = 65;

const LABELS: Record<SegmentKind, string> = {
  working: "Working",
  "not-working": "Not working",
  covered: "Covered",
  gap: "Gap",
  medicare: "Medicare",
  "social-security": "Social Security",
};

function segment(kind: SegmentKind, from: number, to: number): Segment {
  return { kind, from, to, label: LABELS[kind] };
}

// Mirrors who the simulation charges healthcare for, so the two never disagree.
function coverIn(
  input: SimInput,
  retireYears: Map<string, number>,
  person: SimPerson,
  year: number,
): SegmentKind {
  const worksAt = (id: string) => (retireYears.get(id) ?? -Infinity) > year;
  if (worksAt(person.id)) return "working";
  if (year >= person.birthYear + MEDICARE_AGE) return "medicare";

  const anyoneRetired = input.people.some((p) => (retireYears.get(p.id) ?? Infinity) <= year);
  if (!anyoneRetired) return "not-working";
  if (!input.people.some((p) => worksAt(p.id))) return "gap";
  if (isAtHome(input, person)) return "not-working";
  return input.partnerCoverage ? "covered" : "gap";
}

// The first year this person's benefit is above zero, by the same rules annualSocialSecurity pays it.
function benefitStart(
  input: SimInput,
  retireYears: Map<string, number>,
  person: SimPerson,
): number | null {
  const fullBenefit = (p: SimPerson) => {
    const retires = retireYears.get(p.id);
    return benefitAtFra(p, retires === undefined ? p.retireAge : retires - p.birthYear);
  };
  const claimYear = (p: SimPerson) => p.birthYear + p.claimAge;
  if (fullBenefit(person) > 0) return claimYear(person);

  // With no record of their own, a spouse draws on their partner's once both have claimed.
  const married =
    input.filingStatus === "MARRIED_JOINT" || input.filingStatus === "MARRIED_SEPARATE";
  const partner =
    input.people.length === 2 ? input.people.find((p) => p.id !== person.id) : undefined;
  if (!married || !partner || fullBenefit(partner) <= 0) return null;
  return Math.max(claimYear(person), claimYear(partner));
}

export function buildLanes(input: SimInput, shift: number): PersonLanes[] {
  const retireYears = retirementYears(input, shift);
  const end = Math.max(...input.people.map((p) => p.birthYear + input.planToAge));

  return input.people.map((person) => {
    const cover: Segment[] = [];
    for (let year = input.startYear; year < end; year++) {
      const kind = coverIn(input, retireYears, person, year);
      const last = cover.at(-1);
      if (last?.kind === kind) last.to = year + 1;
      else cover.push(segment(kind, year, year + 1));
    }
    const starts = benefitStart(input, retireYears, person);
    const claim = starts === null ? end : Math.max(input.startYear, starts);
    const cutToNothing = input.ssCutPercent >= 100 && claim >= input.ssCutStartYear;
    const income = claim < end && !cutToNothing ? [segment("social-security", claim, end)] : [];
    return { personId: person.id, name: person.name, cover, income };
  });
}
