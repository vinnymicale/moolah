// Inputs to the retirement simulation. All money is in today's dollars, and
// percent fields are human-readable: 7 means 7%.

import type { FilingStatus } from "@/generated/prisma/enums";

export interface SimPerson {
  id: string;
  name: string;
  birthYear: number;
  /** Retirement is January of birthYear + retireAge. */
  retireAge: number;
  salary: number;
  salaryGrowthRate: number;
  /** SSA estimate, assumes work continues. */
  ssMonthlyAtFra: number;
  /** Both null, or both set. */
  ssStopWorkAge: number | null;
  /** Benefit at full retirement age if work stops at ssStopWorkAge. */
  ssStopWorkMonthly: number | null;
  claimAge: number;
  /** Per year. */
  healthcarePre65: number;
  /** Per year. */
  healthcareFrom65: number;
  // Indexed from startYear, as if this person never retires. Already capped at IRS limits.
  /** Everything they pay in. */
  ownContributions: number[];
  /** The EMPLOYEE_PRETAX part of ownContributions. */
  pretaxContributions: number[];
  employerContributions: number[];
}

export type ItemStart = { type: "year"; year: number } | { type: "age"; age: number } | { type: "retirement" };

/** An end year is the last year included. */
export type ItemEnd = { type: "year"; year: number } | { type: "years"; count: number } | { type: "never" };

export interface SimItem {
  id: string;
  name: string;
  kind: "income" | "cost";
  /** Today's dollars. */
  annualAmount: number;
  /** Required for "age" and "retirement" starts. */
  personId: string | null;
  start: ItemStart;
  end: ItemEnd;
  inflationLinked: boolean;
  affectsSavings: boolean;
  enabled: boolean;
}

/** Someone who dies in January of this year. */
export interface Death {
  personId: string;
  year: number;
}

export interface SimInput {
  startYear: number;
  /** Months left this year / 12, current month included. */
  firstYearFraction: number;
  startingBalance: number;
  people: SimPerson[];
  items: SimItem[];
  jointContributions: number[];
  /** 0 in the real plan. */
  extraMonthlySavings: number;
  /** False in the real plan. */
  stopContributing: boolean;
  annualSpending: number;
  /** Share of annualSpending one person still needs after the other dies. */
  survivorSpendingPercent: number;
  taxAllowancePercent: number;
  /** Points a year above inflation. */
  healthcareGrowth: number;
  ssCutPercent: number;
  ssCutStartYear: number;
  expectedReturn: number;
  inflationRate: number;
  volatility: number;
  planToAge: number;
  partnerCoverage: boolean;
  filingStatus: FilingStatus;
  /** Set only while checking what an early death would do. */
  death?: Death;
}

export const PLAN_DEFAULTS = {
  survivorSpendingPercent: 75,
  taxAllowancePercent: 10,
  healthcarePre65: 18000,
  healthcareFrom65: 7500,
  healthcareGrowth: 1.5,
  volatility: 12,
  planToAge: 95,
  claimAge: 67,
  ssCutPercent: 0,
  ssCutStartYear: 2033,
} as const;

export const SS_CUT_PRESET = { percent: 22, startYear: 2033 } as const;
