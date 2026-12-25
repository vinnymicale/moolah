// Social Security retirement and spousal benefit rules.
//
// Full retirement age and delayed credits: 20 CFR 404.409 and 404.313. Early
// claiming reductions: 20 CFR 404.410. Only the birth year is known, so the
// month-of-birth rules (such as a January 1 birthday counting as the year
// before) are ignored.

import type { SimInput, SimPerson } from "./types";

const LATEST_CLAIM_AGE = 70;

export function fullRetirementMonths(birthYear: number): number {
  if (birthYear <= 1937) return 65 * 12;
  if (birthYear <= 1942) return 65 * 12 + 2 * (birthYear - 1937);
  if (birthYear <= 1954) return 66 * 12;
  if (birthYear <= 1959) return 66 * 12 + 2 * (birthYear - 1954);
  return 67 * 12;
}

// The first 36 early months cost more each than the ones before them.
function earlyReduction(monthsEarly: number, firstRate: number): number {
  return Math.min(monthsEarly, 36) * firstRate + Math.max(monthsEarly - 36, 0) * (5 / 1200);
}

/** Share of the full benefit paid to a worker claiming at this age. */
export function claimingFactor(birthYear: number, claimAge: number): number {
  const months = Math.min(claimAge, LATEST_CLAIM_AGE) * 12 - fullRetirementMonths(birthYear);
  if (months >= 0) return 1 + months * (2 / 300);
  return 1 - earlyReduction(-months, 5 / 900);
}

/** Share of the maximum spousal top-up. Waiting past full retirement age adds nothing. */
export function spousalFactor(birthYear: number, startAge: number): number {
  const monthsEarly = Math.max(fullRetirementMonths(birthYear) - startAge * 12, 0);
  return 1 - earlyReduction(monthsEarly, 25 / 3600);
}

/** Monthly benefit at full retirement age, given the age work stops. */
export function benefitAtFra(person: SimPerson, retireAge: number): number {
  const { birthYear, claimAge, ssMonthlyAtFra, ssStopWorkAge, ssStopWorkMonthly } = person;
  if (ssStopWorkAge === null || ssStopWorkMonthly === null) return ssMonthlyAtFra;
  if (retireAge <= ssStopWorkAge) return ssStopWorkMonthly;

  const fullFromAge = Math.min(claimAge, fullRetirementMonths(birthYear) / 12);
  if (retireAge >= fullFromAge) return ssMonthlyAtFra;

  const share = (retireAge - ssStopWorkAge) / (fullFromAge - ssStopWorkAge);
  return ssStopWorkMonthly + share * (ssMonthlyAtFra - ssStopWorkMonthly);
}

const claimYear = (person: SimPerson) => person.birthYear + person.claimAge;

/** The household's benefits for one calendar year, after any cut. */
export function annualSocialSecurity(input: SimInput, retireYears: Map<string, number>, year: number): number {
  const { people, filingStatus } = input;
  const fullBenefit = (person: SimPerson) => {
    const retireYear = retireYears.get(person.id);
    return benefitAtFra(person, retireYear === undefined ? person.retireAge : retireYear - person.birthYear);
  };

  let monthly = 0;
  for (const person of people) {
    if (year >= claimYear(person)) monthly += fullBenefit(person) * claimingFactor(person.birthYear, person.claimAge);
  }

  const married = filingStatus === "MARRIED_JOINT" || filingStatus === "MARRIED_SEPARATE";
  if (married && people.length === 2) {
    const bothClaimed = Math.max(...people.map(claimYear));
    if (year >= bothClaimed) {
      const [first, second] = people;
      for (const [own, other] of [
        [first, second],
        [second, first],
      ]) {
        const shortfall = Math.max(0, fullBenefit(other) / 2 - fullBenefit(own));
        monthly += shortfall * spousalFactor(own.birthYear, bothClaimed - own.birthYear);
      }
    }
  }

  const cut = year >= input.ssCutStartYear ? input.ssCutPercent / 100 : 0;
  return monthly * 12 * (1 - cut);
}
