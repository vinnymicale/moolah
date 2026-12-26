// What the setup wizard holds while it is being filled in, and how that turns
// into what gets saved. Kept apart from the component so it can be tested.

import type { FilingStatus } from "@/generated/prisma/enums";
import type { PlanAccountDTO, PlanSettingsDTO } from "@/lib/queries/retirement-plan";
import { isWorkplacePlan, needsOwner, type AccountKind } from "@/lib/retirement-plan/account-kinds";
import {
  accountSettingsSchema,
  birthYearProblem,
  employerMatchSchema,
  personSchema,
  planToAgeProblem,
  planSettingsSchema,
  scheduleSchema,
  type SetupInput,
} from "@/lib/retirement-plan/inputs";
import { PLAN_DEFAULTS } from "@/lib/retirement-plan/types";

export const STEPS = ["People", "Accounts", "Contributions", "Spending", "Review"] as const;
export type Step = (typeof STEPS)[number];

export const JOINT = "joint";
/** Several people could own it, and nobody has said who does. */
export const UNCHOSEN = "";

export interface PersonDraft {
  key: string;
  name: string;
  userId: string;
  birthYear: string;
  retireAge: string;
  salary: string;
  ssMonthlyAtFra: string;
  claimAge: string;
  healthcarePre65: string;
  healthcareFrom65: string;
}

export type OwnSource = "EMPLOYEE_PRETAX" | "EMPLOYEE_ROTH" | "AFTER_TAX";

export interface AccountDraft {
  id: string;
  name: string;
  balance: number;
  /** Included before setup, so leaving it out has to be saved. */
  includedByDefault: boolean;
  hasSchedule: boolean;
  hasMatch: boolean;
  included: boolean;
  kind: AccountKind;
  /** A person's key or JOINT. Read it through ownerOf, which fills in the default. */
  owner: string | null;
  isRoth: boolean;
  governmental: boolean;
  rothContributions: string;
  contributes: boolean;
  basis: "AMOUNT" | "PERCENT_OF_SALARY";
  /** Dollars each time, or a percent of salary, by basis. */
  size: string;
  frequency: "WEEKLY" | "BIWEEKLY" | "MONTHLY";
  /** Read it through sourceOf, which follows the kind until someone chooses. */
  source: OwnSource | null;
  matched: boolean;
  matchPercent: string;
  matchUpTo: string;
}

export interface SetupDraft {
  people: PersonDraft[];
  accounts: AccountDraft[];
  annualSpending: string;
  taxAllowancePercent: string;
  /** Read it through filingStatusOf. */
  filingStatus: FilingStatus | null;
  /** A plan that was never finished keeps the assumptions it had. */
  savedSettings: PlanSettingsDTO | null;
}

export function newPerson(key: string, over: Partial<PersonDraft> = {}): PersonDraft {
  return {
    key,
    name: "",
    userId: "",
    birthYear: "",
    retireAge: "65",
    salary: "",
    ssMonthlyAtFra: "",
    claimAge: String(PLAN_DEFAULTS.claimAge),
    healthcarePre65: String(PLAN_DEFAULTS.healthcarePre65),
    healthcareFrom65: String(PLAN_DEFAULTS.healthcareFrom65),
    ...over,
  };
}

export function newAccount(account: PlanAccountDTO, hasMatch: boolean): AccountDraft {
  return {
    id: account.id,
    name: account.name,
    balance: account.balance,
    includedByDefault: account.included,
    hasSchedule: account.hasActiveSchedule,
    hasMatch,
    included: account.included,
    kind: account.kind,
    owner: null,
    isRoth: account.isRoth,
    governmental: account.governmental,
    rothContributions: String(account.rothContributions),
    contributes: false,
    basis: "AMOUNT",
    size: "",
    frequency: "MONTHLY",
    source: null,
    matched: false,
    matchPercent: "100",
    matchUpTo: "3",
  };
}

export function ownerOf(account: AccountDraft, people: PersonDraft[]): string {
  if (people.some((p) => p.key === account.owner)) return account.owner!;
  if (people.length === 1) return people[0].key;
  return needsOwner(account.kind) ? UNCHOSEN : JOINT;
}

export function sourceOf(account: AccountDraft): OwnSource {
  return account.source ?? usualSource(account);
}

/** The kind of money that normally goes into an account like this. */
export function usualSource({ kind, isRoth }: { kind: AccountKind; isRoth: boolean }): OwnSource {
  if (kind === "ROTH_IRA" || (isWorkplacePlan(kind) && isRoth)) return "EMPLOYEE_ROTH";
  return needsOwner(kind) ? "EMPLOYEE_PRETAX" : "AFTER_TAX";
}

export function filingStatusOf(draft: SetupDraft): FilingStatus {
  if (draft.filingStatus) return draft.filingStatus;
  return draft.people.length > 1 ? "MARRIED_JOINT" : "SINGLE";
}

export function canHaveMatch(kind: AccountKind): boolean {
  return isWorkplacePlan(kind) || kind === "SIMPLE_IRA";
}

/** Someone whose employer matches nothing saves a formula of 0%. */
export function matchPays(match: { tiers: { matchPercent: number }[] }): boolean {
  return match.tiers.some((t) => t.matchPercent > 0);
}

/** The household-wide values, with the ones setup doesn't ask for at their defaults. */
export function settingsOf(draft: SetupDraft): SetupInput["settings"] {
  const saved = draft.savedSettings;
  return {
    annualSpending: draft.annualSpending,
    survivorSpendingPercent: saved?.survivorSpendingPercent ?? PLAN_DEFAULTS.survivorSpendingPercent,
    taxAllowancePercent: draft.taxAllowancePercent,
    filingStatus: filingStatusOf(draft),
    expectedReturn: saved?.expectedReturn ?? 7,
    inflationRate: saved?.inflationRate ?? 3,
    healthcareGrowth: saved?.healthcareGrowth ?? PLAN_DEFAULTS.healthcareGrowth,
    volatility: saved?.volatility ?? PLAN_DEFAULTS.volatility,
    planToAge: saved?.planToAge ?? PLAN_DEFAULTS.planToAge,
    partnerCoverage: saved?.partnerCoverage ?? true,
    ssCutPercent: PLAN_DEFAULTS.ssCutPercent,
    ssCutStartYear: PLAN_DEFAULTS.ssCutStartYear,
  };
}

function personInput(p: PersonDraft): SetupInput["people"][number] {
  return {
    name: p.name,
    userId: p.userId || null,
    birthYear: p.birthYear,
    retireAge: p.retireAge,
    salary: p.salary,
    ssMonthlyAtFra: p.ssMonthlyAtFra,
    claimAge: p.claimAge,
    healthcarePre65: p.healthcarePre65,
    healthcareFrom65: p.healthcareFrom65,
    salaryGrowthRate: 0,
    ssStopWorkAge: null,
    ssStopWorkMonthly: null,
    hsaFamily: false,
  };
}

function accountInput(a: AccountDraft, people: PersonDraft[]): SetupInput["accounts"][number] {
  const owner = people.findIndex((p) => p.key === ownerOf(a, people));
  return {
    financialAccountId: a.id,
    owner: owner === -1 ? null : owner,
    included: a.included,
    kind: a.kind,
    isRoth: a.isRoth,
    governmental: a.governmental,
    // The field is hidden otherwise, so what was typed before must not block saving.
    rothContributions: a.included && a.kind === "ROTH_IRA" ? a.rothContributions : 0,
  };
}

function scheduleInput(a: AccountDraft, todayISO: string): SetupInput["schedules"][number] {
  const monthly = a.frequency === "MONTHLY";
  return {
    financialAccountId: a.id,
    basis: a.basis,
    amount: a.basis === "AMOUNT" ? a.size : null,
    percentOfSalary: a.basis === "PERCENT_OF_SALARY" ? a.size : null,
    source: sourceOf(a),
    frequency: a.frequency,
    interval: 1,
    startDate: todayISO,
    dayOfMonth: monthly ? 1 : null,
    weekday: monthly ? null : 5,
  };
}

const matchInput = (a: AccountDraft): SetupInput["matches"][number] => ({
  financialAccountId: a.id,
  tiers: [{ matchPercent: a.matchPercent, upToPercentOfSalary: a.matchUpTo }],
  annualCap: null,
});

const addsSchedule = (a: AccountDraft) => a.included && a.contributes && !a.hasSchedule;
const addsMatch = (a: AccountDraft) => a.included && a.matched && !a.hasMatch && canHaveMatch(a.kind);

export function toSetupInput(draft: SetupDraft, todayISO: string): SetupInput {
  const { people, accounts } = draft;
  return {
    people: people.map(personInput),
    accounts: accounts.filter((a) => a.included || a.includedByDefault).map((a) => accountInput(a, people)),
    schedules: accounts.filter(addsSchedule).map((a) => scheduleInput(a, todayISO)),
    matches: accounts.filter(addsMatch).map(matchInput),
    settings: settingsOf(draft),
  };
}

interface Schema {
  safeParse(value: unknown): { success: true } | { success: false; error: { issues: { message: string }[] } };
}

function problem(schema: Schema, value: unknown, about?: string): string | null {
  const result = schema.safeParse(value);
  if (result.success) return null;
  const message = result.error.issues[0].message;
  return about ? `${about}: ${message}` : message;
}

const first = <T>(rows: T[], check: (row: T, index: number) => string | null): string | null => {
  for (const [index, row] of rows.entries()) {
    const found = check(row, index);
    if (found) return found;
  }
  return null;
};

/** What stops someone leaving a step, so a mistake shows beside the field and not at the end. */
export function stepProblem(step: Step, draft: SetupDraft, todayISO: string): string | null {
  const { people, accounts } = draft;
  const included = accounts.filter((a) => a.included);
  const thisYear = Number(todayISO.slice(0, 4));
  const checkPeople = () =>
    first(people, (p, i) => {
      const about = people.length > 1 ? p.name.trim() || `Person ${i + 1}` : undefined;
      const invalid = problem(personSchema, personInput(p), about);
      if (invalid) return invalid;
      const future = birthYearProblem(Number(p.birthYear), thisYear);
      return future && about ? `${about}: ${future}` : future;
    });

  switch (step) {
    case "People":
      return (
        checkPeople() ??
        planToAgeProblem(people.map((p) => Number(p.birthYear)), Number(settingsOf(draft).planToAge), thisYear)
      );
    case "Accounts":
      return first(included, (a) =>
        ownerOf(a, people) === UNCHOSEN
          ? `Choose who owns ${a.name}.`
          : problem(accountSettingsSchema, { ...accountInput(a, people), personId: null }, a.name),
      );
    case "Contributions":
      return (
        first(accounts.filter(addsSchedule), (a) =>
          a.basis === "PERCENT_OF_SALARY" && ownerOf(a, people) === JOINT
            ? `${a.name} is joint, so enter a dollar amount or choose one owner.`
            : problem(scheduleSchema, scheduleInput(a, todayISO), a.name),
        ) ?? first(accounts.filter(addsMatch), (a) => problem(employerMatchSchema, matchInput(a), a.name))
      );
    case "Spending":
      return problem(planSettingsSchema, settingsOf(draft)) ?? checkPeople();
    case "Review":
      return null;
  }
}
