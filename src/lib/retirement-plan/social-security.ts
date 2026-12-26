// Social Security retirement, spousal and survivor benefit rules.
//
// Full retirement age and delayed credits: 20 CFR 404.409 and 404.313. Early
// claiming reductions: 20 CFR 404.410. Survivor amounts: 20 CFR 404.338. Only the birth year is known, so the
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

const SURVIVOR_AGE = 60;

/** Survivors reach full retirement age on the schedule of people born two years earlier. */
const survivorFullMonths = (birthYear: number) => fullRetirementMonths(birthYear - 2);

/** Share of the survivor benefit paid when it starts at this age, rising evenly from 71.5% at 60. */
export function survivorFactor(birthYear: number, startAge: number): number {
  const full = survivorFullMonths(birthYear);
  const span = full - SURVIVOR_AGE * 12;
  const monthsEarly = Math.min(Math.max(full - startAge * 12, 0), span);
  return 1 - 0.285 * (monthsEarly / span);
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

/** What a survivor is paid a month on the record of the person who died, starting at `startAge`. */
function survivorBenefit(lost: SimPerson, fullBenefit: number, deathYear: number, birthYear: number, startAge: number) {
  const hadClaimed = claimYear(lost) < deathYear;
  const factor = claimingFactor(lost.birthYear, hadClaimed ? lost.claimAge : deathYear - lost.birthYear);
  const amount = fullBenefit * Math.max(1, factor) * survivorFactor(birthYear, startAge);
  // An early claim limits the survivor to that benefit, or 82.5% of the full one if that's more.
  return hadClaimed ? Math.min(amount, fullBenefit * Math.max(factor, 0.825)) : amount;
}

/**
 * The first year a survivor benefit is paid: from 60, once work stops. Earnings can
 * withhold it before full retirement age, so someone still working waits until then.
 */
function survivorStart(survivor: SimPerson, retireYear: number | undefined, deathYear: number): number {
  const fullYear = Math.ceil(survivor.birthYear + survivorFullMonths(survivor.birthYear) / 12);
  const stopsWork = Math.min(retireYear ?? -Infinity, fullYear);
  return Math.max(deathYear, survivor.birthYear + SURVIVOR_AGE, stopsWork);
}

/** The household's benefits for one calendar year, after any cut. */
export function annualSocialSecurity(input: SimInput, retireYears: Map<string, number>, year: number): number {
  const { people, filingStatus, death } = input;
  const fullBenefit = (person: SimPerson) => {
    const retireYear = retireYears.get(person.id);
    return benefitAtFra(person, retireYear === undefined ? person.retireAge : retireYear - person.birthYear);
  };

  const ownBenefit = (person: SimPerson) =>
    year >= claimYear(person) ? fullBenefit(person) * claimingFactor(person.birthYear, person.claimAge) : 0;
  const married = filingStatus === "MARRIED_JOINT" || filingStatus === "MARRIED_SEPARATE";

  let monthly = 0;
  const lost = death && year >= death.year ? people.find((p) => p.id === death.personId) : undefined;
  if (lost && death) {
    for (const person of people.filter((p) => p !== lost)) {
      const start = survivorStart(person, retireYears.get(person.id), death.year);
      const survivor =
        married && people.length === 2 && year >= start
          ? survivorBenefit(lost, fullBenefit(lost), death.year, person.birthYear, start - person.birthYear)
          : 0;
      monthly += Math.max(ownBenefit(person), survivor);
    }
  } else {
    for (const person of people) monthly += ownBenefit(person);
  }

  if (!lost && married && people.length === 2) {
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
