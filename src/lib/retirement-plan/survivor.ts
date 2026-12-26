// What the plan looks like for one person if the other dies early.

import { retirementYears, simulateOdds } from "./simulate";
import type { SimInput } from "./types";

const YEARS_LATER = 10;

export interface SurvivorMoment {
  year: number;
  /** "later" is ten years after they retire, or ten years from now once they have. */
  when: "next" | "retirement" | "later";
}

export interface SurvivorRow {
  personId: string;
  dies: string;
  survives: string;
  /** One per moment. */
  odds: number[];
}

export interface SurvivorCheck {
  moments: SurvivorMoment[];
  rows: SurvivorRow[];
}

function momentsFor({ startYear }: SimInput, retireYear: number): SurvivorMoment[] {
  const next = startYear + 1;
  if (retireYear <= startYear) {
    return [
      { year: next, when: "next" },
      { year: startYear + YEARS_LATER, when: "later" },
    ];
  }
  return [
    ...(retireYear > next ? [{ year: next, when: "next" as const }] : []),
    { year: retireYear, when: "retirement" },
    { year: retireYear + YEARS_LATER, when: "later" },
  ];
}

export function survivorCheck(input: SimInput, shift: number): SurvivorCheck | null {
  const { people, planToAge } = input;
  const retireYears = retirementYears(input, shift);
  if (people.length !== 2 || retireYears.size === 0) return null;

  // Past either one's last age there is no early death to check, or nobody left to check it for.
  const covered = (year: number) => people.every((p) => year < p.birthYear + planToAge);
  const moments = momentsFor(input, Math.max(...retireYears.values())).filter((m) => covered(m.year));
  if (moments.length === 0) return null;

  const [first, second] = people;
  const rows = [
    [first, second],
    [second, first],
  ].map(([lost, left]) => ({
    personId: lost.id,
    dies: lost.name,
    survives: left.name,
    odds: moments.map(({ year }) => simulateOdds({ ...input, death: { personId: lost.id, year } }, shift)),
  }));
  return { moments, rows };
}
