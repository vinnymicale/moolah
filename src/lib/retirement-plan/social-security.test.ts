import { describe, expect, it } from "vitest";
import {
  annualSocialSecurity,
  benefitAtFra,
  claimingFactor,
  fullRetirementMonths,
  spousalFactor,
  survivorFactor,
} from "./social-security";
import { PLAN_DEFAULTS, type SimInput, type SimPerson } from "./types";

function person(overrides: Partial<SimPerson> = {}): SimPerson {
  return {
    id: "a",
    name: "Alex",
    birthYear: 1970,
    retireAge: 67,
    salary: 100_000,
    salaryGrowthRate: 0,
    ssMonthlyAtFra: 2000,
    ssStopWorkAge: null,
    ssStopWorkMonthly: null,
    claimAge: 67,
    healthcarePre65: PLAN_DEFAULTS.healthcarePre65,
    healthcareFrom65: PLAN_DEFAULTS.healthcareFrom65,
    ownContributions: [],
    pretaxContributions: [],
    employerContributions: [],
    ...overrides,
  };
}

function household(people: SimPerson[], overrides: Partial<SimInput> = {}): SimInput {
  return {
    startYear: 2026,
    firstYearFraction: 1,
    startingBalance: 0,
    people,
    items: [],
    jointContributions: [],
    extraMonthlySavings: 0,
    stopContributing: false,
    annualSpending: 60_000,
    survivorSpendingPercent: PLAN_DEFAULTS.survivorSpendingPercent,
    taxAllowancePercent: PLAN_DEFAULTS.taxAllowancePercent,
    healthcareGrowth: PLAN_DEFAULTS.healthcareGrowth,
    ssCutPercent: PLAN_DEFAULTS.ssCutPercent,
    ssCutStartYear: PLAN_DEFAULTS.ssCutStartYear,
    expectedReturn: 7,
    inflationRate: 3,
    volatility: PLAN_DEFAULTS.volatility,
    planToAge: PLAN_DEFAULTS.planToAge,
    partnerCoverage: false,
    filingStatus: "MARRIED_JOINT",
    ...overrides,
  };
}

const total = (input: SimInput, year: number) => annualSocialSecurity(input, new Map(), year);

describe("claimingFactor", () => {
  it.each([
    [1970, 62, 0.7],
    [1970, 67, 1],
    [1970, 70, 1.24],
    [1957, 62, 0.725],
    [1957, 70, 1.28],
    [1954, 62, 0.75],
  ])("born %i claiming at %i gets %f of the full benefit", (born, age, factor) => {
    expect(claimingFactor(born, age)).toBeCloseTo(factor, 6);
  });
});

describe("fullRetirementMonths", () => {
  it.each([
    [1937, 780],
    [1938, 782],
    [1942, 790],
    [1943, 792],
    [1954, 792],
    [1955, 794],
    [1959, 802],
    [1960, 804],
  ])("born %i reaches full retirement age at %i months", (born, months) => {
    expect(fullRetirementMonths(born)).toBe(months);
  });
});

describe("spousalFactor", () => {
  it.each([
    [1970, 62, 0.65],
    [1970, 64, 0.75],
    [1970, 67, 1],
    [1970, 70, 1],
  ])("a spousal top-up for someone born %i starting at %i is %f of the maximum", (born, age, factor) => {
    expect(spousalFactor(born, age)).toBeCloseTo(factor, 6);
  });
});

describe("benefitAtFra", () => {
  const stopsEarly = person({ ssStopWorkAge: 55, ssStopWorkMonthly: 1400 });

  it.each([
    [50, 1400],
    [55, 1400],
    [61, 1700],
    [67, 2000],
    [70, 2000],
  ])("retiring at %i gives %i a month", (retireAge, monthly) => {
    expect(benefitAtFra(stopsEarly, retireAge)).toBeCloseTo(monthly, 6);
  });

  it("is the full estimate at any age without a stop-work figure", () => {
    expect(benefitAtFra(person(), 40)).toBe(2000);
    expect(benefitAtFra(person(), 67)).toBe(2000);
  });
});

describe("annualSocialSecurity", () => {
  it("starts the year the claiming age is reached", () => {
    const input = household([person()]);
    expect(total(input, 2036)).toBe(0);
    expect(total(input, 2037)).toBeCloseTo(24_000, 6);
  });

  it("applies the cut from its start year", () => {
    const input = household([person({ birthYear: 1960 })], { ssCutPercent: 22, ssCutStartYear: 2033 });
    expect(total(input, 2032)).toBeCloseTo(24_000, 6);
    expect(total(input, 2033)).toBeCloseTo(18_720, 6);
  });

  it("uses the simulated retirement year for the stop-work figure", () => {
    const input = household([person({ ssStopWorkAge: 55, ssStopWorkMonthly: 1400 })]);
    expect(annualSocialSecurity(input, new Map([["a", 2025]]), 2037)).toBeCloseTo(16_800, 6);
  });

  const higher = person();
  const lower = person({ id: "b", name: "Blair", ssMonthlyAtFra: 400 });

  it("tops up the lower earner of a married couple to half the higher benefit", () => {
    expect(total(household([higher, lower]), 2037)).toBeCloseTo(36_000, 6);
  });

  it("gives no top-up to an unmarried pair", () => {
    expect(total(household([higher, lower], { filingStatus: "SINGLE" }), 2037)).toBeCloseTo(28_800, 6);
  });

  it("holds the top-up until both have claimed", () => {
    const input = household([person({ claimAge: 70 }), lower]);
    expect(total(input, 2037)).toBeCloseTo(4800, 6);
    expect(total(input, 2040)).toBeCloseTo(24_000 * 1.24 + 4800 + 7200, 6);
  });

  it("gives no top-up to three people", () => {
    const third = person({ id: "c", name: "Casey", ssMonthlyAtFra: 0 });
    expect(total(household([higher, lower, third]), 2037)).toBeCloseTo(28_800, 6);
  });
});

describe("survivorFactor", () => {
  it.each([
    [1970, 60, 0.715],
    [1970, 67, 1],
    [1970, 72, 1],
    // Survivors born in 1960 reach full retirement age at 66 and 8 months, not 67.
    [1960, 63.5, 1 - (0.285 * 38) / 80],
  ])("born %i, starting at %d", (birthYear, age, expected) => {
    expect(survivorFactor(birthYear, age)).toBeCloseTo(expected, 10);
  });
});

describe("after a death", () => {
  const lost = (over: Partial<SimPerson> = {}) => person({ id: "lost", ...over });
  const left = (over: Partial<SimPerson> = {}) => person({ id: "left", ssMonthlyAtFra: 800, ...over });
  const monthly = (
    people: SimPerson[],
    deathYear: number,
    year: number,
    { retires = 2030, ...over }: Partial<SimInput> & { retires?: number } = {},
  ) =>
    annualSocialSecurity(
      household(people, { ...over, death: { personId: "lost", year: deathYear } }),
      new Map([["left", retires]]),
      year,
    ) / 12;

  it("leaves the larger of the two benefits, not both", () => {
    expect(monthly([lost(), left()], 2045, 2044)).toBeCloseTo(2_800 + 200);
    expect(monthly([lost(), left()], 2045, 2045)).toBeCloseTo(2_000);
    expect(monthly([lost({ ssMonthlyAtFra: 500 }), left()], 2045, 2045)).toBeCloseTo(800);
  });

  it("keeps at least 82.5% when the person who died claimed early", () => {
    expect(monthly([lost({ claimAge: 62 }), left()], 2045, 2045)).toBeCloseTo(1_650);
  });

  it("passes on what waiting past full retirement age earned, claimed or not", () => {
    expect(monthly([lost({ claimAge: 70 }), left()], 2045, 2045)).toBeCloseTo(2_480);
    expect(monthly([lost({ claimAge: 70 }), left()], 2039, 2039)).toBeCloseTo(2_320);
  });

  it("starts at 60 once work stops, reduced for good, or at full retirement age while still working", () => {
    const people = [lost(), left({ ssMonthlyAtFra: 0 })];
    expect(monthly(people, 2027, 2029, { retires: 2027 })).toBe(0);
    expect(monthly(people, 2027, 2030, { retires: 2027 })).toBeCloseTo(1_430);
    expect(monthly(people, 2027, 2050, { retires: 2027 })).toBeCloseTo(1_430);
    expect(monthly(people, 2027, 2036, { retires: 2040 })).toBe(0);
    expect(monthly(people, 2027, 2037, { retires: 2040 })).toBeCloseTo(2_000);
  });

  it("pays only the survivor's own benefit to someone who wasn't married", () => {
    expect(monthly([lost(), left()], 2045, 2045, { filingStatus: "SINGLE" })).toBeCloseTo(800);
  });

  it("applies a cut", () => {
    expect(monthly([lost(), left()], 2045, 2045, { ssCutPercent: 25 })).toBeCloseTo(1_500);
  });
});
