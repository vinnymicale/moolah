// Who is working, covered or uncovered in each year, for the picture under the plan.

import { isAtHome, retirementYears } from "./simulate";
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
    const claim = Math.max(input.startYear, person.birthYear + person.claimAge);
    const income = claim < end ? [segment("social-security", claim, end)] : [];
    return { personId: person.id, name: person.name, cover, income };
  });
}
