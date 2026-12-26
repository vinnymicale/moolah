// Everything the Plan tab and the plan's settings need: the saved tables turned
// into the simulation's input, plus the first answer worked out from it.

import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { addUTCMonths, parseISODay } from "@/lib/dates";
import { isDemoMode } from "@/lib/demo-guard";
import { fromCents, sumMoney, toCents, toNumber } from "@/lib/money";
import {
  defaultIncluded,
  needsOwner,
  type AccountKind,
  type LimitGroup,
} from "@/lib/retirement-plan/account-kinds";
import { answerPlan, shownShift, type PlanAnswer } from "@/lib/retirement-plan/answer";
import {
  buildContributions,
  type OwnedMatch,
  type OwnedSchedule,
} from "@/lib/retirement-plan/contributions";
import { ensurePeople } from "@/lib/retirement-plan/convert";
import { earlyAccessGap, type AccessAccount, type EarlyAccess } from "@/lib/retirement-plan/early-access";
import { overridesSchema, type ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { lastYear, simulateBands, type BandPoint } from "@/lib/retirement-plan/simulate";
import { suggestSpending, type SpendingSuggestion } from "@/lib/retirement-plan/spending";
import type { ItemEnd, ItemStart, SimInput, SimItem } from "@/lib/retirement-plan/types";
import type { RetirementPlan } from "@/generated/prisma/client";
import type { FilingStatus } from "@/generated/prisma/enums";
import { accountSettings, isActiveOn, parseMatchTiers, seesLeftOutAccounts } from "./retirement";
import { loadSpendingTxns } from "./retirement-spending";

export interface PersonDTO {
  id: string;
  name: string;
  userId: string | null;
  isViewer: boolean;
  birthYear: number;
  retireAge: number;
  salary: number;
  salaryGrowthRate: number;
  ssMonthlyAtFra: number;
  ssStopWorkAge: number | null;
  ssStopWorkMonthly: number | null;
  claimAge: number;
  healthcarePre65: number;
  healthcareFrom65: number;
  hsaFamily: boolean;
}

export interface PlanAccountDTO {
  id: string;
  name: string;
  type: string;
  balance: number;
  color: string;
  included: boolean;
  kind: AccountKind;
  isRoth: boolean;
  governmental: boolean;
  rothContributions: number;
  ownerId: string | null;
  /** In the plan, but its kind belongs to one person and nobody is set. */
  needsOwner: boolean;
  hasActiveSchedule: boolean;
}

export interface ScenarioDTO {
  id: string;
  name: string;
  overrides: ScenarioOverrides;
  createdByName: string | null;
}

export interface LoanSuggestion {
  accountId: string;
  name: string;
  annualAmount: number;
  endYear: number;
}

/** The household-wide settings. Anything set per person is on PersonDTO. */
export interface PlanSettingsDTO {
  /** Null until converted or set up. */
  annualSpending: number | null;
  taxAllowancePercent: number;
  healthcareGrowth: number;
  ssCutPercent: number;
  ssCutStartYear: number;
  expectedReturn: number;
  inflationRate: number;
  volatility: number;
  planToAge: number;
  partnerCoverage: boolean;
  filingStatus: FilingStatus;
}

export interface RetirementPlanView {
  status: "no-accounts" | "setup" | "ready";
  /** Null until the plan is set up. */
  input: SimInput | null;
  answer: PlanAnswer | null;
  /** For the headline year, or the best year when none is safe. */
  bands: BandPoint[];
  earlyAccess: EarlyAccess | null;
  accessAccounts: AccessAccount[];
  capped: { personId: string; group: LimitGroup }[];
  people: PersonDTO[];
  scenarios: ScenarioDTO[];
  settings: PlanSettingsDTO | null;
  items: SimItem[];
  /** Included accounts, then left-out ones if the viewer may edit the plan or view accounts. */
  accounts: PlanAccountDTO[];
  members: { userId: string; name: string }[];
  spendingSuggestion: SpendingSuggestion | null;
  /** Empty for someone who can't edit the plan. */
  loanSuggestions: LoanSuggestion[];
  needsReview: boolean;
  /** Where converted spending came from. Null once it has been set by hand, or when there is none. */
  spendingSource: "transactions" | "salary" | null;
}

const itemKindSchema = z.enum(["income", "cost"]);
const itemStartSchema: z.ZodType<ItemStart> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("year"), year: z.number().int() }),
  z.object({ type: z.literal("age"), age: z.number().int() }),
  z.object({ type: z.literal("retirement") }),
]);
const itemEndSchema: z.ZodType<ItemEnd> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("year"), year: z.number().int() }),
  z.object({ type: z.literal("years"), count: z.number().int().min(1) }),
  z.object({ type: z.literal("never") }),
]);

const normalizedName = (name: string) => name.trim().toLowerCase();

export async function getRetirementPlanView({
  householdId,
  todayISO,
  viewerId,
  canManage,
  canViewAccounts,
  canViewTransactions,
}: {
  householdId: string;
  todayISO: string;
  viewerId: string | null;
  canManage: boolean;
  canViewAccounts: boolean;
  canViewTransactions: boolean;
}): Promise<RetirementPlanView> {
  if (!isDemoMode()) await ensurePeople(householdId, todayISO);

  const today = parseISODay(todayISO);
  const startYear = today.getUTCFullYear();

  const [
    plan,
    personRows,
    accountRows,
    scheduleRows,
    matchRows,
    itemRows,
    scenarioRows,
    memberRows,
    spendingTxns,
  ] = await Promise.all([
    prisma.retirementPlan.findUnique({ where: { householdId } }),
    prisma.retirementPerson.findMany({
      where: { householdId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    prisma.financialAccount.findMany({
      where: { householdId, archived: false },
      select: {
        id: true,
        name: true,
        type: true,
        isAsset: true,
        currentBalance: true,
        color: true,
        minimumPayment: true,
        termMonths: true,
        originationDate: true,
        retirementSettings: true,
      },
      orderBy: { name: "asc" },
    }),
    prisma.contributionSchedule.findMany({ where: { householdId, archived: false } }),
    prisma.employerMatch.findMany({ where: { householdId } }),
    prisma.retirementItem.findMany({
      where: { householdId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    prisma.retirementScenario.findMany({
      where: { householdId },
      include: { createdBy: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.householdMember.findMany({
      where: { householdId },
      select: { userId: true, user: { select: { name: true } } },
      orderBy: { joinedAt: "asc" },
    }),
    canViewTransactions ? loadSpendingTxns(householdId, todayISO) : null,
  ]);

  const people: PersonDTO[] = personRows.map((p) => ({
    id: p.id,
    name: p.name,
    userId: p.userId,
    isViewer: viewerId !== null && p.userId === viewerId,
    birthYear: p.birthYear,
    retireAge: p.retireAge,
    salary: toNumber(p.salary),
    salaryGrowthRate: toNumber(p.salaryGrowthRate),
    ssMonthlyAtFra: toNumber(p.ssMonthlyAtFra),
    ssStopWorkAge: p.ssStopWorkAge,
    ssStopWorkMonthly: p.ssStopWorkMonthly === null ? null : toNumber(p.ssStopWorkMonthly),
    claimAge: p.claimAge,
    healthcarePre65: toNumber(p.healthcarePre65),
    healthcareFrom65: toNumber(p.healthcareFrom65),
    hsaFamily: p.hsaFamily,
  }));

  const scheduledAccounts = new Set(
    scheduleRows.filter((s) => isActiveOn(s, today)).map((s) => s.financialAccountId),
  );
  const accounts: PlanAccountDTO[] = accountRows
    .filter((a) => a.isAsset)
    .map((a) => {
      const { included, kind, isRoth, ownerId } = accountSettings(a);
      const saved = a.retirementSettings;
      return {
        id: a.id,
        name: a.name,
        type: a.type,
        balance: toNumber(a.currentBalance),
        color: a.color,
        included,
        kind,
        isRoth,
        governmental: saved?.governmental ?? true,
        rothContributions: toNumber(saved?.rothContributions),
        ownerId,
        needsOwner: included && needsOwner(kind) && ownerId === null,
        hasActiveSchedule: scheduledAccounts.has(a.id),
      };
    })
    .sort((a, b) => Number(b.included) - Number(a.included));
  const included = accounts.filter((a) => a.included);

  const items: SimItem[] = itemRows.flatMap((row) => {
    const kind = itemKindSchema.safeParse(row.kind);
    const start = itemStartSchema.safeParse(row.start);
    const end = itemEndSchema.safeParse(row.end);
    // An age or a retirement date means nothing without someone to take it from.
    const placed = start.success && (start.data.type === "year" || row.personId !== null);
    if (!kind.success || !placed || !end.success) {
      console.warn(`[retirement] skipped unusable dated item ${row.id}`);
      return [];
    }
    return [{
      id: row.id,
      name: row.name,
      kind: kind.data,
      annualAmount: toNumber(row.annualAmount),
      personId: row.personId,
      start: start.data,
      end: end.data,
      inflationLinked: row.inflationLinked,
      affectsSavings: row.affectsSavings,
      enabled: true,
    }];
  });

  const scenarios: ScenarioDTO[] = scenarioRows.flatMap((row) => {
    const overrides = overridesSchema.safeParse(row.overrides);
    if (!overrides.success) {
      console.warn(`[retirement] skipped unreadable scenario ${row.id}`);
      return [];
    }
    return [{
      id: row.id,
      name: row.name,
      overrides: overrides.data,
      createdByName: row.createdBy?.name ?? null,
    }];
  });

  const itemNames = new Set(itemRows.map((i) => normalizedName(i.name)));
  const loanSuggestions: LoanSuggestion[] = !canManage ? [] : accountRows.flatMap((a) => {
    const payment = toNumber(a.minimumPayment);
    if (a.type !== "LOAN" || toNumber(a.currentBalance) <= 0 || payment <= 0 || !a.termMonths || !a.originationDate) return [];
    const endYear = addUTCMonths(a.originationDate, a.termMonths).getUTCFullYear();
    if (endYear <= startYear || itemNames.has(normalizedName(a.name))) return [];
    return [{ accountId: a.id, name: a.name, annualAmount: fromCents(toCents(payment) * 12), endYear }];
  });

  const settings: PlanSettingsDTO | null = plan && {
    annualSpending: plan.annualSpending === null ? null : toNumber(plan.annualSpending),
    taxAllowancePercent: toNumber(plan.taxAllowancePercent),
    healthcareGrowth: toNumber(plan.healthcareGrowth),
    ssCutPercent: toNumber(plan.ssCutPercent),
    ssCutStartYear: plan.ssCutStartYear,
    expectedReturn: toNumber(plan.expectedReturn),
    inflationRate: toNumber(plan.inflationRate),
    volatility: toNumber(plan.volatility),
    planToAge: plan.planToAge,
    partnerCoverage: plan.partnerCoverage,
    filingStatus: plan.filingStatus,
  };

  const view: RetirementPlanView = {
    status: accounts.some((a) => a.included || defaultIncluded(a.type)) ? "setup" : "no-accounts",
    input: null,
    answer: null,
    bands: [],
    earlyAccess: null,
    accessAccounts: included.map((a) => ({
      ownerId: a.ownerId,
      kind: a.kind,
      governmental: a.governmental,
      balance: a.balance,
      rothContributions: a.rothContributions,
      currentEmployer: a.hasActiveSchedule,
    })),
    capped: [],
    people,
    scenarios,
    settings,
    items,
    // The status above still counts the ones held back.
    accounts: seesLeftOutAccounts({ canManage, canViewAccounts }) ? accounts : included,
    members: memberRows.map((m) => ({ userId: m.userId, name: m.user.name ?? "Unnamed" })),
    spendingSuggestion: spendingTxns && suggestSpending(spendingTxns, todayISO),
    loanSuggestions,
    needsReview: false,
    spendingSource: null,
  };
  // An old plan with no birth year is complete but can't be converted, so it has
  // no people and has to go through setup again.
  if (view.status === "no-accounts" || !plan?.completedAt || !settings || people.length === 0) return view;

  const schedules: OwnedSchedule[] = scheduleRows.map((s) => ({
    financialAccountId: s.financialAccountId,
    basis: s.basis,
    amount: toNumber(s.amount),
    percentOfSalary: s.percentOfSalary === null ? null : toNumber(s.percentOfSalary),
    source: s.source,
    frequency: s.frequency,
    interval: s.interval,
    startDate: s.startDate,
    endDate: s.endDate,
    dayOfMonth: s.dayOfMonth,
    weekday: s.weekday,
  }));
  const matches: OwnedMatch[] = matchRows.flatMap((m) => {
    const tiers = parseMatchTiers(m);
    const annualCap = m.annualCap === null ? null : toNumber(m.annualCap);
    return tiers ? [{ accountId: m.financialAccountId, tiers, annualCap }] : [];
  });

  const { input, capped } = buildInput({
    todayISO,
    settings,
    people,
    items,
    included,
    schedules,
    matches,
  });
  const answer = answerPlan(input);
  const shift = shownShift(answer);

  return {
    ...view,
    status: "ready",
    input,
    answer,
    bands: shift === null ? [] : simulateBands(input, shift),
    earlyAccess: shift === null ? null : earlyAccessGap(input, view.accessAccounts, shift),
    capped,
    needsReview: plan.convertedAt !== null && plan.reviewedAt === null,
    spendingSource: convertedSpendingSource(plan),
  };
}

// Conversion stamps the row twice in one short transaction. A later update means
// someone has saved the settings since.
const CONVERSION_MS = 10_000;

function convertedSpendingSource(plan: RetirementPlan): RetirementPlanView["spendingSource"] {
  if (plan.convertedAt === null || plan.reviewedAt !== null || plan.annualSpending === null) return null;
  if (plan.updatedAt.getTime() - plan.convertedAt.getTime() > CONVERSION_MS) return null;
  const fromSalary = (toNumber(plan.currentAnnualSalary) * toNumber(plan.incomeReplacementRatio)) / 100;
  // The saved amount was rounded by the database, which can differ by a cent.
  return Math.abs(toCents(plan.annualSpending) - toCents(fromSalary)) <= 1 ? "salary" : "transactions";
}

function buildInput({
  todayISO,
  settings,
  people,
  items,
  included,
  schedules,
  matches,
}: {
  todayISO: string;
  settings: PlanSettingsDTO;
  people: PersonDTO[];
  items: SimItem[];
  included: PlanAccountDTO[];
  schedules: OwnedSchedule[];
  matches: OwnedMatch[];
}): { input: SimInput; capped: { personId: string; group: LimitGroup }[] } {
  const today = parseISODay(todayISO);
  const startYear = today.getUTCFullYear();

  const base: SimInput = {
    ...settings,
    // The answer reports 0 as missing spending rather than calculating with it.
    annualSpending: settings.annualSpending ?? 0,
    startYear,
    firstYearFraction: (12 - today.getUTCMonth()) / 12,
    startingBalance: sumMoney(included.map((a) => a.balance)),
    people: people.map((p) => ({
      id: p.id,
      name: p.name,
      birthYear: p.birthYear,
      retireAge: p.retireAge,
      salary: p.salary,
      salaryGrowthRate: p.salaryGrowthRate,
      ssMonthlyAtFra: p.ssMonthlyAtFra,
      ssStopWorkAge: p.ssStopWorkAge,
      ssStopWorkMonthly: p.ssStopWorkMonthly,
      claimAge: p.claimAge,
      healthcarePre65: p.healthcarePre65,
      healthcareFrom65: p.healthcareFrom65,
      ownContributions: [],
      pretaxContributions: [],
      employerContributions: [],
    })),
    items,
    jointContributions: [],
    extraMonthlySavings: 0,
    stopContributing: false,
  };

  const { byPerson, joint, capped } = buildContributions({
    todayISO,
    years: Math.max(0, lastYear(base) - startYear + 1),
    people,
    accounts: included,
    schedules,
    matches,
  });
  return {
    input: {
      ...base,
      people: base.people.map((p) => ({ ...p, ...byPerson.get(p.id) })),
      jointContributions: joint,
    },
    capped,
  };
}
