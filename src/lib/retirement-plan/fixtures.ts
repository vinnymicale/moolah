// Small, round-numbered inputs for tests, so results can be worked by hand.

import type { SimInput, SimItem, SimPerson } from "./types";

// Longer than any horizon the tests use.
const everyYear = (amount: number) => Array<number>(100).fill(amount);

export function person(over: Partial<SimPerson> = {}): SimPerson {
  return {
    id: "a",
    name: "Alex",
    birthYear: 1967,
    retireAge: 62,
    salary: 60_000,
    salaryGrowthRate: 0,
    ssMonthlyAtFra: 0,
    ssStopWorkAge: null,
    ssStopWorkMonthly: null,
    claimAge: 67,
    healthcarePre65: 1_000,
    healthcareFrom65: 0,
    ownContributions: everyYear(10_000),
    pretaxContributions: everyYear(0),
    employerContributions: everyYear(0),
    ...over,
  };
}

export function item(over: Partial<SimItem> = {}): SimItem {
  return {
    id: "item",
    name: "Item",
    kind: "cost",
    annualAmount: 5_000,
    personId: null,
    start: { type: "year", year: 2027 },
    end: { type: "never" },
    inflationLinked: true,
    affectsSavings: false,
    enabled: true,
    ...over,
  };
}

export function input(over: Partial<SimInput> = {}): SimInput {
  return {
    startYear: 2027,
    firstYearFraction: 1,
    startingBalance: 100_000,
    people: [],
    items: [],
    jointContributions: [],
    extraMonthlySavings: 0,
    stopContributing: false,
    annualSpending: 30_000,
    survivorSpendingPercent: 75,
    taxAllowancePercent: 10,
    healthcareGrowth: 0,
    ssCutPercent: 0,
    ssCutStartYear: 2033,
    expectedReturn: 0,
    inflationRate: 0,
    volatility: 0,
    planToAge: 65,
    partnerCoverage: true,
    filingStatus: "SINGLE",
    ...over,
  };
}
