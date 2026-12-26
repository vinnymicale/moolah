// Assembles everything the /retirement page renders.
//
// The calc modules are pure and take assumptions as arguments; this is the only
// layer that touches the database, so it reads rows, converts Decimals to
// numbers, and hands plain data to the calculators.

import { prisma } from "@/lib/prisma";
import { toNumber, sumMoney } from "@/lib/money";
import { addUTCMonths, isoDay, parseISODay } from "@/lib/dates";
import { getNetWorthHistory } from "@/lib/snapshots";
import {
  matchTiersSchema,
  OCCURRENCES_PER_YEAR,
  percentScheduleAmount,
  type ContributionBasis,
  type MatchTier,
  type RetirementAssumptions,
  type ContributionRecord,
  type ScheduledContribution,
} from "@/lib/retirement-types";
import {
  projectRetirement,
  monthsUntilRetirement,
  type ProjectionResult,
} from "@/lib/retirement-projection";
import { computeRetirementTarget, type RetirementTarget } from "@/lib/retirement-target";
import { computeRequiredSavings, type RequiredSavings } from "@/lib/required-savings";
import { monthlyEmployerMatch, salaryAfterRealGrowth } from "@/lib/employer-match-monthly";
import {
  computeContributionLimits,
  computeMatch,
  taxYearOf,
  type ContributionLimitReport,
  type MatchResult,
} from "@/lib/contribution-limits";
import { attributeGrowth, type GrowthAttribution } from "@/lib/retirement-growth";
import { buildAccountAdvice, type AccountAdvice } from "@/lib/account-advice";
import { isDemoMode } from "@/lib/demo-guard";
import {
  defaultIncluded,
  defaultIsRoth,
  defaultKind,
  isWorkplacePlan,
  limitGroup,
  type AccountKind,
} from "@/lib/retirement-plan/account-kinds";
import { ensurePeople } from "@/lib/retirement-plan/convert";
import type { Prisma } from "@/generated/prisma/client";
import type { ContributionSource, FilingStatus } from "@/generated/prisma/enums";

/** Growth attribution looks back this far. */
const GROWTH_LOOKBACK_MONTHS = 12;

export interface RetirementAccountDTO {
  id: string;
  name: string;
  type: string;
  balance: number;
  color: string;
  /** IRA-type, so contributions can be designated for the prior tax year. */
  isIra: boolean;
}

export interface ContributionDTO {
  id: string;
  accountName: string;
  date: string;
  amount: number;
  source: ContributionSource;
  /** Set only when the contribution counts toward a year other than its deposit year. */
  taxYear: number | null;
  note: string | null;
}

/** One person's side of the Details panels, covering only the accounts they own. */
export interface PersonDetails {
  personId: string;
  name: string;
  /** Its `match` is always null: a person can have several, so see `matches`. */
  limits: ContributionLimitReport;
  matches: { accountId: string; accountName: string; result: MatchResult }[];
  advice: AccountAdvice;
  schedules: ContributionScheduleDTO[];
}

export interface RetirementPageData {
  hasPlan: boolean;
  hasAccounts: boolean;
  assumptions: RetirementAssumptions | null;
  accounts: RetirementAccountDTO[];
  totalBalance: number;
  projection: ProjectionResult | null;
  coastProjection: ProjectionResult | null;
  target: RetirementTarget | null;
  requiredSavings: RequiredSavings | null;
  /** Limits, matches and advice, one entry per person. Empty until a plan is complete. */
  people: PersonDetails[];
  growth: GrowthAttribution | null;
  recentContributions: ContributionDTO[];
  /** Hand-entered YTD totals for the current tax year. Empty when none are set. */
  ytdContributions: YtdContributionDTO[];
  /** The tax year the limit bars and YTD totals cover. */
  currentTaxYear: number;
  /** Tax years that have contributions or YTD totals, newest first, always including the current one. */
  availableTaxYears: number[];
  /** Monthly total of the user's own scheduled contributions, match excluded. */
  currentMonthlyContribution: number;
  /** Active schedules with their cadence and implied rate, for display. */
  contributionSchedules: ContributionScheduleDTO[];
  /** Monthly employer match earned at that contribution pace. */
  currentMonthlyEmployerMatch: number;
  /** Every saved match formula, for editing. */
  employerMatches: EmployerMatchDTO[];
  /** Real return derived from expectedReturn and inflationRate, as a percent. */
  realAnnualReturn: number;
}

export interface EmployerMatchDTO {
  financialAccountId: string;
  tiers: MatchTier[];
  annualCap: number | null;
}

/**
 * One active contribution schedule, for display. `amount` is the per-occurrence
 * dollars actually used in the projection - derived from salary for percent
 * schedules - and `percentOfSalary` is filled in for both bases so a flat-dollar
 * schedule shows the rate it really works out to.
 */
export interface ContributionScheduleDTO {
  id: string;
  financialAccountId: string;
  accountName: string;
  basis: ContributionBasis;
  amount: number;
  percentOfSalary: number | null;
  source: ContributionSource;
  frequency: ScheduledContribution["frequency"];
  interval: number;
  /** ISO day. Carried so the edit form can round-trip timing it doesn't show. */
  startDate: string;
  endDate: string | null;
  dayOfMonth: number | null;
  weekday: number | null;
}

export interface YtdContributionDTO {
  financialAccountId: string;
  source: ContributionSource;
  amount: number;
}

/** Average occurrences per month for each frequency, for normalising a schedule to monthly. */
const OCCURRENCES_PER_MONTH: Record<string, number> = {
  DAILY: 30.44,
  WEEKLY: 52 / 12,
  BIWEEKLY: 26 / 12,
  MONTHLY: 1,
  YEARLY: 1 / 12,
};

function scheduleToMonthly(s: ScheduledContribution): number {
  const per = OCCURRENCES_PER_MONTH[s.frequency] ?? 1;
  return (s.amount * per) / (s.interval || 1);
}

/**
 * Whether a schedule is running on a given day. The projection handles start and
 * end dates itself, but the "current" figures - monthly contribution, the
 * deferral rate the match is judged against, and the schedule list on the page -
 * are about today, so a schedule that hasn't started or has already ended must
 * not count toward them.
 */
export function isActiveOn(s: { startDate: Date; endDate: Date | null }, day: Date): boolean {
  if (s.startDate.getTime() > day.getTime()) return false;
  return s.endDate === null || s.endDate.getTime() >= day.getTime();
}

/** How the plan treats an account. One nobody has set up yet gets the defaults and no owner. */
export function accountSettings(account: {
  type: string;
  name: string;
  retirementSettings?: {
    included: boolean;
    kind: AccountKind;
    isRoth: boolean;
    personId: string | null;
  } | null;
}): { included: boolean; kind: AccountKind; isRoth: boolean; ownerId: string | null } {
  const saved = account.retirementSettings;
  const kind = saved?.kind ?? defaultKind(account.type, account.name);
  return {
    included: saved?.included ?? defaultIncluded(account.type),
    kind,
    isRoth: saved?.isRoth ?? defaultIsRoth(kind, account.name),
    ownerId: saved?.personId ?? null,
  };
}

/** The tiers of a saved match, or null, logged, when they no longer parse. */
export function parseMatchTiers(match: { id: string; tiers: Prisma.JsonValue }): MatchTier[] | null {
  const parsed = matchTiersSchema.safeParse(match.tiers);
  if (parsed.success) return parsed.data;
  console.warn(`[retirement] skipped unreadable employer match ${match.id}`);
  return null;
}

/** The person fields the Details panels calculate from. */
interface Owner {
  id: string;
  name: string;
  birthYear: number;
  salary: number;
  salaryGrowthRate: number;
  hsaFamily: boolean;
}

const isElectiveDeferral = (s: { source: ContributionSource }) =>
  s.source === "EMPLOYEE_PRETAX" || s.source === "EMPLOYEE_ROTH";

const monthlyTotal = (schedules: ScheduledContribution[]) =>
  Math.round(schedules.reduce((sum, s) => sum + scheduleToMonthly(s), 0) * 100) / 100;

export async function getRetirementPageData(
  householdId: string,
  todayISO: string,
  selectedTaxYear?: number,
): Promise<RetirementPageData> {
  const today = parseISODay(todayISO);
  const thisYear = today.getUTCFullYear();
  // A future year has no limits to report against, so anything past this one
  // falls back rather than rendering an empty set of bars.
  const currentTaxYear =
    selectedTaxYear != null && selectedTaxYear <= thisYear ? selectedTaxYear : thisYear;

  if (!isDemoMode()) await ensurePeople(householdId, todayISO);

  const [planRow, accountRows, contributionRows, scheduleRows, ytdRows, personRows, matchRows] = await Promise.all([
    prisma.retirementPlan.findUnique({ where: { householdId } }),
    prisma.financialAccount.findMany({
      where: { householdId, isAsset: true },
      select: {
        id: true,
        name: true,
        type: true,
        currentBalance: true,
        color: true,
        archived: true,
        retirementSettings: { select: { included: true, kind: true, isRoth: true, personId: true } },
      },
      orderBy: { name: "asc" },
    }),
    prisma.contribution.findMany({
      where: { householdId },
      orderBy: { date: "desc" },
      include: { financialAccount: { select: { name: true } } },
    }),
    prisma.contributionSchedule.findMany({ where: { householdId, archived: false } }),
    prisma.ytdContribution.findMany({ where: { householdId } }),
    prisma.retirementPerson.findMany({
      where: { householdId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    prisma.employerMatch.findMany({ where: { householdId }, orderBy: { createdAt: "asc" } }),
  ]);

  const owners: Owner[] = personRows.map((p) => ({
    id: p.id,
    name: p.name,
    birthYear: p.birthYear,
    salary: toNumber(p.salary),
    salaryGrowthRate: toNumber(p.salaryGrowthRate),
    hsaFamily: p.hsaFamily,
  }));
  // Demo mode never converts, so a demo seeded before people existed has only
  // the old plan. Read it as one person who owns everything.
  const standIn: Owner | null =
    owners.length === 0 && planRow?.birthYear != null
      ? {
          id: "plan",
          name: "You",
          birthYear: planRow.birthYear,
          salary: toNumber(planRow.currentAnnualSalary),
          salaryGrowthRate: toNumber(planRow.salaryGrowthRate),
          hsaFamily: false,
        }
      : null;
  if (standIn) owners.push(standIn);

  const settledAccounts = accountRows.map((a) => {
    const settings = accountSettings(a);
    return { ...a, ...settings, ownerId: standIn?.id ?? settings.ownerId };
  });
  const accountById = new Map(settledAccounts.map((a) => [a.id, a]));
  const ownerOf = (accountId: string) =>
    owners.find((o) => o.id === accountById.get(accountId)?.ownerId) ?? null;
  const openAccounts = settledAccounts.filter((a) => !a.archived);
  const openIds = new Set(openAccounts.map((a) => a.id));
  const includedAccounts = openAccounts.filter((a) => a.included);
  const includedIds = new Set(includedAccounts.map((a) => a.id));

  const ytdRowsForYear = ytdRows.filter((y) => y.year === currentTaxYear);

  const ytdContributions: YtdContributionDTO[] = ytdRowsForYear.map((y) => ({
    financialAccountId: y.financialAccountId,
    source: y.source,
    amount: toNumber(y.amount),
  }));

  const accounts: RetirementAccountDTO[] = includedAccounts.map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type,
    balance: toNumber(a.currentBalance),
    color: a.color,
    isIra: a.kind.endsWith("_IRA"),
  }));
  const totalBalance = sumMoney(accounts.map((a) => a.balance));

  const contributions: ContributionRecord[] = contributionRows.map((c) => ({
    financialAccountId: c.financialAccountId,
    date: c.date,
    amount: toNumber(c.amount),
    source: c.source,
    taxYear: c.taxYear,
  }));

  // The years the picker can offer. The current year is always there even with
  // nothing logged yet, so a fresh account still has a year to sit on.
  const availableTaxYears = [
    ...new Set([
      thisYear,
      ...contributions.map(taxYearOf),
      ...ytdRows.map((y) => y.year),
      currentTaxYear,
    ]),
  ]
    .filter((y) => y <= thisYear)
    .sort((a, b) => b - a);

  // Percent-of-salary schedules resolve against the owner's salary here so
  // nothing downstream has to care about the basis. Without an owner or a salary
  // they contribute nothing rather than throwing.
  const schedules: (ScheduledContribution & { basis: ContributionBasis })[] = scheduleRows.map((s) => ({
    financialAccountId: s.financialAccountId,
    basis: s.basis,
    amount:
      s.basis === "PERCENT_OF_SALARY"
        ? percentScheduleAmount({
            percentOfSalary: toNumber(s.percentOfSalary),
            annualSalary: ownerOf(s.financialAccountId)?.salary ?? 0,
            frequency: s.frequency,
            interval: s.interval,
          })
        : toNumber(s.amount),
    source: s.source,
    frequency: s.frequency,
    interval: s.interval,
    startDate: s.startDate,
    endDate: s.endDate,
    dayOfMonth: s.dayOfMonth,
    weekday: s.weekday,
  }));

  // The projection still sees a schedule starting next year, which belongs in
  // the future, but everything describing today is drawn from the active ones.
  const includedSchedules = schedules.filter((s) => includedIds.has(s.financialAccountId));
  const activeSchedules = schedules.filter((s) => isActiveOn(s, today));

  const contributionSchedules: ContributionScheduleDTO[] = scheduleRows.flatMap((row, i) => {
    const s = schedules[i];
    if (!isActiveOn(s, today) || !openIds.has(s.financialAccountId)) return [];
    // Dollar schedules get their rate derived too, so a $258 biweekly deferral
    // reads as the 5.8% it actually is rather than the 6% the user intended.
    const salary = ownerOf(s.financialAccountId)?.salary ?? 0;
    const annual = (s.amount * OCCURRENCES_PER_YEAR[s.frequency]) / (s.interval || 1);
    return [{
      id: row.id,
      financialAccountId: s.financialAccountId,
      accountName: accountById.get(s.financialAccountId)?.name ?? "Account",
      basis: s.basis,
      amount: s.amount,
      percentOfSalary:
        s.basis === "PERCENT_OF_SALARY"
          ? toNumber(row.percentOfSalary)
          : salary > 0
            ? (annual / salary) * 100
            : null,
      source: s.source,
      frequency: s.frequency,
      interval: s.interval,
      startDate: isoDay(s.startDate),
      endDate: s.endDate ? isoDay(s.endDate) : null,
      dayOfMonth: s.dayOfMonth,
      weekday: s.weekday,
    }];
  });

  const currentMonthlyContribution = monthlyTotal(
    activeSchedules.filter((s) => includedIds.has(s.financialAccountId)),
  );

  // Only elective deferrals earn a match; after-tax and rollover money does not.
  const monthlyDeferralInto = (accountIds: Set<string>) =>
    monthlyTotal(
      activeSchedules.filter((s) => isElectiveDeferral(s) && accountIds.has(s.financialAccountId)),
    );

  const employerMatches: EmployerMatchDTO[] = matchRows.flatMap((row) => {
    const tiers = parseMatchTiers(row);
    if (!tiers || !openIds.has(row.financialAccountId)) return [];
    return [{
      financialAccountId: row.financialAccountId,
      tiers,
      annualCap: row.annualCap ? toNumber(row.annualCap) : null,
    }];
  });

  // Scoped to the selected year so the log lines up with the limit bars above
  // it; a deposit backdated to a prior year shows under that year, not this one.
  const recentContributions: ContributionDTO[] = contributionRows
    .filter((c) => (c.taxYear ?? c.date.getUTCFullYear()) === currentTaxYear)
    .slice(0, 10)
    .map((c) => ({
      id: c.id,
      accountName: c.financialAccount.name,
      date: isoDay(c.date),
      amount: toNumber(c.amount),
      source: c.source,
      taxYear: c.taxYear,
      note: c.note,
    }));

  const hasAccounts = openAccounts.some((a) => a.included || defaultIncluded(a.type));

  const unplanned = {
    hasPlan: false,
    hasAccounts,
    assumptions: null,
    accounts,
    totalBalance,
    projection: null,
    coastProjection: null,
    target: null,
    requiredSavings: null,
    people: [],
    growth: null,
    recentContributions,
    ytdContributions,
    currentTaxYear,
    availableTaxYears,
    currentMonthlyContribution,
    contributionSchedules,
    currentMonthlyEmployerMatch: 0,
    employerMatches,
    realAnnualReturn: 0,
  };
  if (planRow === null || planRow.completedAt === null) return unplanned;

  const people = personDetails({
    owners,
    // The conversion uses the same figure when it finds no transaction history.
    annualSpending:
      planRow.annualSpending !== null
        ? toNumber(planRow.annualSpending)
        : (toNumber(planRow.currentAnnualSalary) * toNumber(planRow.incomeReplacementRatio)) / 100,
    filingStatus: planRow.filingStatus,
    taxYear: currentTaxYear,
    accounts: settledAccounts,
    contributions,
    ytdContributions,
    contributionSchedules,
    employerMatches,
    annualDeferralInto: (accountIds) => monthlyDeferralInto(accountIds) * 12,
  });

  // Growth attribution over the last year of snapshot history, restricted to
  // the accounts in the plan. endBalance is totalBalance, which sums
  // only those accounts, so startBalance has to come from the same set - a
  // whole-portfolio figure here would subtract balances that were never in the
  // end total and report the difference as market return.
  //
  // lookbackStart is inclusive and today is treated as the exclusive-on-both-
  // sides upper bound inside attributeGrowth (it expands occurrences to
  // addUTCDays(endDate, -1) and filters contributions with date < endDate), so
  // passing `today` here as endDate is correct - it does not need to be pushed
  // forward a day.
  const lookbackStart = addUTCMonths(today, -GROWTH_LOOKBACK_MONTHS);
  const retirementAccountIds = accounts.map((a) => a.id);
  // Each account's last snapshot at or before the lookback start. Accounts with
  // no snapshot that far back simply do not contribute to the start balance.
  const priorSnapshots = retirementAccountIds.length
    ? await prisma.accountSnapshot.findMany({
        where: { accountId: { in: retirementAccountIds }, date: { lte: lookbackStart } },
        orderBy: { date: "desc" },
        select: { accountId: true, balance: true },
      })
    : [];
  const startByAccount = new Map<string, number>();
  for (const s of priorSnapshots) {
    if (!startByAccount.has(s.accountId)) startByAccount.set(s.accountId, toNumber(s.balance));
  }
  const growth =
    startByAccount.size > 0
      ? attributeGrowth({
          startBalance: sumMoney([...startByAccount.values()]),
          endBalance: totalBalance,
          contributions: contributions.filter((c) => includedIds.has(c.financialAccountId)),
          schedules: includedSchedules,
          startDate: lookbackStart,
          endDate: today,
        })
      : null;

  // Each match is judged on its own account's deferrals and its owner's pay.
  const earnedMatches = employerMatches.flatMap((match) => {
    const { financialAccountId } = match;
    const owner = ownerOf(financialAccountId);
    const monthlyDeferral = monthlyDeferralInto(new Set([financialAccountId]));
    if (!owner || monthlyDeferral <= 0 || !includedIds.has(financialAccountId)) return [];
    return [{ ...match, owner, monthlyDeferral }];
  });

  const currentMonthlyEmployerMatch = sumMoney(
    earnedMatches.map((m) =>
      monthlyEmployerMatch({
        monthlyDeferral: m.monthlyDeferral,
        annualSalary: m.owner.salary,
        tiers: m.tiers,
        annualCap: m.annualCap,
      }),
    ),
  );

  // Only the old projection needs this. People carry their own birth years.
  if (planRow.birthYear === null) {
    return { ...unplanned, hasPlan: true, people, growth, currentMonthlyEmployerMatch };
  }

  const assumptions: RetirementAssumptions = {
    birthYear: planRow.birthYear,
    targetRetirementAge: planRow.targetRetirementAge,
    expectedReturn: toNumber(planRow.expectedReturn),
    inflationRate: toNumber(planRow.inflationRate),
    incomeReplacementRatio: toNumber(planRow.incomeReplacementRatio),
    safeWithdrawalRate: toNumber(planRow.safeWithdrawalRate),
    expectedSocialSecurityMonthly: toNumber(planRow.expectedSocialSecurityMonthly),
    currentAnnualSalary: toNumber(planRow.currentAnnualSalary),
    salaryGrowthRate: toNumber(planRow.salaryGrowthRate),
    filingStatus: planRow.filingStatus,
  };

  const realAnnualReturn =
    ((1 + assumptions.expectedReturn / 100) / (1 + assumptions.inflationRate / 100) - 1) * 100;

  // The match is real money landing in the account, so the projection has to
  // compound it alongside the user's own contributions. Modelling it as extra
  // monthly schedules keeps the engine unchanged and lets the match ride the
  // same grow-then-add convention.
  //
  // Tiers are a share of salary, so a rising real salary raises the match too.
  // One schedule per year steps the matched amount up over the horizon; at a
  // zero growth rate every rung is identical and this collapses to a single
  // flat match.
  const startOfHorizon = parseISODay(todayISO);
  const monthsToRetirement = monthsUntilRetirement(assumptions, startOfHorizon);
  const yearsToRetirement = Math.ceil(monthsToRetirement / 12);

  // A percent-of-salary schedule holds its share of pay as salary rises, so it
  // gets the same yearly rungs as the match below rather than the flat
  // resolved-today amount. Dollar schedules stay flat: that is what the user
  // literally asked payroll for.
  const projectedSchedules: ScheduledContribution[] = includedSchedules.flatMap((s) => {
    const salaryGrowthRate = ownerOf(s.financialAccountId)?.salaryGrowthRate ?? 0;
    if (s.basis !== "PERCENT_OF_SALARY" || salaryGrowthRate === 0) {
      return [s];
    }
    const rungs: ScheduledContribution[] = [];
    for (let y = 0; y < yearsToRetirement; y++) {
      const growth = salaryAfterRealGrowth(1, salaryGrowthRate, y * 12);
      const rungStart = addUTCMonths(startOfHorizon, y * 12);
      const rungEnd =
        y === yearsToRetirement - 1
          ? addUTCMonths(startOfHorizon, monthsToRetirement)
          : addUTCMonths(startOfHorizon, (y + 1) * 12 - 1);
      // A schedule that ends before this rung starts contributes nothing to it.
      if (s.endDate && s.endDate.getTime() < rungStart.getTime()) break;
      rungs.push({
        ...s,
        amount: s.amount * growth,
        startDate: s.startDate.getTime() > rungStart.getTime() ? s.startDate : rungStart,
        endDate: s.endDate && s.endDate.getTime() < rungEnd.getTime() ? s.endDate : rungEnd,
      });
    }
    return rungs;
  });

  for (const { financialAccountId, owner, monthlyDeferral, tiers, annualCap } of earnedMatches) {
    for (let y = 0; y < yearsToRetirement; y++) {
      // The deferral is assumed to hold as a share of pay, so it rises with
      // salary; otherwise a raise would shrink the percentage deferred and eat
      // into the match rather than growing it. (Percent schedules already do
      // this literally above; this keeps dollar schedules matched the same way.)
      const growth = salaryAfterRealGrowth(1, owner.salaryGrowthRate, y * 12);
      const amount = monthlyEmployerMatch({
        monthlyDeferral: monthlyDeferral * growth,
        annualSalary: owner.salary * growth,
        tiers,
        annualCap,
      });
      if (amount <= 0) continue;
      projectedSchedules.push({
        financialAccountId,
        amount,
        source: "EMPLOYER_MATCH",
        frequency: "MONTHLY",
        interval: 1,
        startDate: addUTCMonths(startOfHorizon, y * 12),
        // The last rung runs to the horizon rather than to its own twelfth
        // month, so a horizon that ends mid-year still gets matched all the way.
        endDate:
          y === yearsToRetirement - 1
            ? addUTCMonths(startOfHorizon, monthsToRetirement)
            : addUTCMonths(startOfHorizon, (y + 1) * 12 - 1),
        dayOfMonth: 1,
        weekday: null,
      });
    }
  }

  const projection = projectRetirement({
    assumptions,
    startingBalance: totalBalance,
    schedules: projectedSchedules,
    todayISO,
  });
  const coastProjection = projectRetirement({
    assumptions,
    startingBalance: totalBalance,
    schedules: projectedSchedules,
    todayISO,
    includeContributions: false,
  });

  const target = computeRetirementTarget(assumptions);

  const requiredSavings = computeRequiredSavings({
    target: target.target,
    startingBalance: totalBalance,
    monthsToRetirement: projection.monthsToRetirement,
    realAnnualReturn,
    currentMonthly: currentMonthlyContribution + currentMonthlyEmployerMatch,
    annualSalary: assumptions.currentAnnualSalary,
  });

  return {
    ...unplanned,
    hasPlan: true,
    assumptions,
    projection,
    coastProjection,
    target,
    requiredSavings,
    people,
    growth,
    currentMonthlyEmployerMatch,
    realAnnualReturn,
  };
}

function personDetails({
  owners,
  annualSpending,
  filingStatus,
  taxYear,
  accounts,
  contributions,
  ytdContributions,
  contributionSchedules,
  employerMatches,
  annualDeferralInto,
}: {
  owners: Owner[];
  annualSpending: number;
  filingStatus: FilingStatus;
  taxYear: number;
  accounts: { id: string; name: string; archived: boolean; kind: AccountKind; ownerId: string | null }[];
  contributions: ContributionRecord[];
  ytdContributions: YtdContributionDTO[];
  contributionSchedules: ContributionScheduleDTO[];
  employerMatches: EmployerMatchDTO[];
  annualDeferralInto: (accountIds: Set<string>) => number;
}): PersonDetails[] {
  const householdSalary = owners.reduce((sum, o) => sum + o.salary, 0);
  const paidInto = new Set(
    [...contributions.filter((c) => taxYearOf(c) === taxYear), ...ytdContributions].map(
      (c) => c.financialAccountId,
    ),
  );

  const filesJointly = filingStatus === "MARRIED_JOINT";
  const shareOfSpending = (salary: number) =>
    householdSalary > 0 ? (annualSpending * salary) / householdSalary : annualSpending / owners.length;

  return owners.map((owner) => {
    const owned = accounts.filter((a) => a.ownerId === owner.id);
    const ownedIds = new Set(owned.map((a) => a.id));
    const mine = <T extends { financialAccountId: string }>(rows: T[]) =>
      rows.filter((row) => ownedIds.has(row.financialAccountId));
    const open = owned.filter((a) => !a.archived);
    const age = taxYear - owner.birthYear;

    const limits = computeContributionLimits({
      contributions: mine(contributions),
      ytdContributions: mine(ytdContributions),
      year: taxYear,
      age,
      // An archived account still uses up a limit in a year money went into it.
      accountKinds: new Map(
        owned.filter((a) => !a.archived || paidInto.has(a.id)).map((a) => [a.id, a.kind]),
      ),
      hsaFamily: owner.hsaFamily,
      annualSalary: owner.salary,
      matchTiers: null,
      matchAnnualCap: null,
      annualDeferralPace: 0,
    });

    const matches = mine(employerMatches).map(({ financialAccountId, tiers, annualCap }) => ({
      accountId: financialAccountId,
      accountName: owned.find((a) => a.id === financialAccountId)!.name,
      result: computeMatch({
        annualSalary: owner.salary,
        annualDeferral: annualDeferralInto(new Set([financialAccountId])),
        tiers,
        annualCap,
      }),
    }));
    const worstMatch = matches.reduce<MatchResult | null>(
      (worst, { result }) => (worst && worst.forfeited >= result.forfeited ? worst : result),
      null,
    );

    // A 457(b) has its own limit, so its deferrals only count without a 401(k)-style plan.
    const deferrable = open.filter((a) => isWorkplacePlan(a.kind) && a.kind !== "K401A");
    const shared = deferrable.filter((a) => limitGroup(a.kind) === "deferral");
    const workplacePlans = shared.length > 0 ? shared : deferrable;

    return {
      personId: owner.id,
      name: owner.name,
      limits,
      matches,
      advice: buildAccountAdvice({
        age,
        // A joint return taxes the household's money together.
        currentIncome: filesJointly ? householdSalary : owner.salary,
        retirementIncome: filesJointly ? annualSpending : shareOfSpending(owner.salary),
        filingStatus,
        taxYear,
        annualContribution: annualDeferralInto(new Set(workplacePlans.map((a) => a.id))),
        match: worstMatch,
        hasWorkplacePlan: workplacePlans.length > 0,
        hasIra: open.some((a) => limitGroup(a.kind) === "ira"),
      }),
      schedules: mine(contributionSchedules),
    };
  });
}

/**
 * Contributed-capital vs. market-gains series for the net-worth chart's optional
 * growth band. Walks snapshot history forward, accumulating contributions so
 * each day splits investment value into money added and money earned.
 */
export async function getInvestmentGrowthSeries(
  householdId: string,
  days: number,
  todayISO: string,
): Promise<{ date: string; contributed: number; gains: number }[]> {
  const [history, contributionRows] = await Promise.all([
    getNetWorthHistory(householdId, days, todayISO),
    prisma.contribution.findMany({ where: { householdId }, orderBy: { date: "asc" } }),
  ]);
  if (history.length === 0) return [];

  const start = parseISODay(history[0].date);
  const baseline = history[0].assets;

  // Cumulative contributions by ISO day, from the window start onward.
  const byDay = new Map<string, number>();
  for (const c of contributionRows) {
    if (c.date.getTime() < start.getTime()) continue;
    const key = isoDay(c.date);
    byDay.set(key, (byDay.get(key) ?? 0) + toNumber(c.amount));
  }

  let cumulative = 0;
  return history.map((point) => {
    cumulative += byDay.get(point.date) ?? 0;
    const contributed = baseline + cumulative;
    return {
      date: point.date,
      contributed: Math.round(contributed * 100) / 100,
      gains: Math.round((point.assets - contributed) * 100) / 100,
    };
  });
}
