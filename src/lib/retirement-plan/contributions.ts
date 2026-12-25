import type { ContributionSource } from "@/generated/prisma/enums";
import { computeMatch, totalAdditionsLimit } from "../contribution-limits";
import { addUTCDays, parseISODay } from "../dates";
import { salaryAfterRealGrowth } from "../employer-match-monthly";
import { expandOccurrences } from "../recurrence";
import {
  electiveDeferralLimit,
  getLimitsForYear,
  hsaLimit,
  iraLimit,
  simpleDeferralLimit,
  type YearLimits,
} from "../retirement-limits";
import {
  percentScheduleAmount,
  type ContributionBasis,
  type MatchTier,
  type ScheduledContribution,
} from "../retirement-types";
import { isWorkplacePlan, limitGroup, type AccountKind, type LimitGroup } from "./account-kinds";
import type { SimPerson } from "./types";

export interface OwnedSchedule extends ScheduledContribution {
  basis: ContributionBasis;
  percentOfSalary: number | null;
}

export interface OwnedMatch {
  accountId: string;
  tiers: MatchTier[];
  annualCap: number | null;
}

export interface PlanAccount {
  id: string;
  ownerId: string | null;
  kind: AccountKind;
}

interface Owner {
  id: string;
  birthYear: number;
  salary: number;
  salaryGrowthRate: number;
  hsaFamily: boolean;
}

type Yearly = Pick<SimPerson, "ownContributions" | "pretaxContributions" | "employerContributions">;

interface Entry {
  accountId: string;
  kind: AccountKind;
  source: ContributionSource;
  amount: number;
}

const DAY_MS = 86_400_000;

const sum = (entries: Entry[]) => entries.reduce((total, e) => total + e.amount, 0);

const isDeferral = (e: Entry) => e.source === "EMPLOYEE_PRETAX" || e.source === "EMPLOYEE_ROTH";

function scale(entries: Entry[], factor: number) {
  for (const e of entries) e.amount *= factor;
}

function countsToward(e: Entry, group: LimitGroup): boolean {
  if (limitGroup(e.kind) !== group) return false;
  // Employer money shares the HSA limit, unlike the other groups.
  if (group === "hsa") return true;
  if (e.source === "EMPLOYER_MATCH") return false;
  return !(e.source === "AFTER_TAX" && isWorkplacePlan(e.kind));
}

function groupLimits(limits: YearLimits, age: number, hsaFamily: boolean): [LimitGroup, number][] {
  return [
    ["deferral", electiveDeferralLimit(limits, age)],
    ["deferral457", electiveDeferralLimit(limits, age)],
    ["simple", simpleDeferralLimit(limits, age)],
    ["ira", iraLimit(limits, age)],
    ["hsa", hsaLimit(limits, age, hsaFamily)],
  ];
}

/** Trims one person's year to the IRS limits, adding the match, and returns the groups that hit one. */
function applyLimits(
  entries: Entry[],
  matches: OwnedMatch[],
  accounts: Map<string, PlanAccount>,
  { limits, age, hsaFamily, salary, yearFraction }: {
    limits: YearLimits;
    age: number;
    hsaFamily: boolean;
    salary: number;
    yearFraction: number;
  },
): LimitGroup[] {
  const hit: LimitGroup[] = [];

  for (const [group, limit] of groupLimits(limits, age, hsaFamily)) {
    const members = entries.filter((e) => countsToward(e, group));
    const total = sum(members);
    if (total <= limit) continue;
    scale(members, limit / total);
    hit.push(group);
  }

  for (const match of matches) {
    const { projectedMatch } = computeMatch({
      // A partial first year only earns match on the pay still to come.
      annualSalary: salary * yearFraction,
      annualDeferral: sum(entries.filter((e) => e.accountId === match.accountId && isDeferral(e))),
      tiers: match.tiers,
      annualCap: match.annualCap === null ? null : match.annualCap * yearFraction,
    });
    if (projectedMatch > 0) {
      const { kind } = accounts.get(match.accountId)!;
      entries.push({ accountId: match.accountId, kind, source: "EMPLOYER_MATCH", amount: projectedMatch });
    }
  }

  const additions = entries.filter((e) => isWorkplacePlan(e.kind) || e.kind === "SEP_IRA");
  const excess = sum(additions) - totalAdditionsLimit(limits, age);
  if (excess > 0) {
    const employer = additions.filter((e) => e.source === "EMPLOYER_MATCH");
    const own = additions.filter((e) => e.source !== "EMPLOYER_MATCH");
    const fromEmployer = Math.min(excess, sum(employer));
    if (fromEmployer > 0) scale(employer, 1 - fromEmployer / sum(employer));
    if (excess > fromEmployer) scale(own, 1 - (excess - fromEmployer) / sum(own));
    hit.push("employer");
  }

  return hit;
}

export function buildContributions({
  todayISO,
  years,
  people,
  accounts,
  schedules,
  matches,
}: {
  todayISO: string;
  years: number;
  people: Owner[];
  accounts: PlanAccount[];
  schedules: OwnedSchedule[];
  matches: OwnedMatch[];
}): {
  byPerson: Map<string, Yearly>;
  joint: number[];
  /** Each group that hit a limit in the first full year. */
  capped: { personId: string; group: LimitGroup }[];
} {
  const windowStart = addUTCDays(parseISODay(todayISO), 1);
  const startYear = Number(todayISO.slice(0, 4));
  const { limits } = getLimitsForYear(startYear);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const personById = new Map(people.map((p) => [p.id, p]));
  const zeros = () => Array<number>(years).fill(0);

  const byPerson = new Map<string, Yearly>(
    people.map((p) => [
      p.id,
      { ownContributions: zeros(), pretaxContributions: zeros(), employerContributions: zeros() },
    ]),
  );
  const joint = zeros();
  const capped: { personId: string; group: LimitGroup }[] = [];

  for (let i = 0; i < years; i++) {
    const year = startYear + i;
    const jan1 = new Date(Date.UTC(year, 0, 1));
    const dec31 = new Date(Date.UTC(year, 11, 31));
    const from = windowStart > jan1 ? windowStart : jan1;
    const daysIn = (start: Date) => Math.max(0, (dec31.getTime() - start.getTime()) / DAY_MS + 1);
    const yearFraction = daysIn(from) / daysIn(jan1);
    if (yearFraction === 0) continue;

    const entriesByOwner = new Map<string | null, Entry[]>();
    for (const s of schedules) {
      const account = accountById.get(s.financialAccountId);
      if (!account || s.source === "ROLLOVER") continue;
      const owner = account.ownerId === null ? undefined : personById.get(account.ownerId);

      let perOccurrence = s.amount;
      if (s.basis === "PERCENT_OF_SALARY") {
        if (!owner) continue;
        perOccurrence = percentScheduleAmount({
          percentOfSalary: s.percentOfSalary ?? 0,
          annualSalary: salaryAfterRealGrowth(owner.salary, owner.salaryGrowthRate, i * 12),
          frequency: s.frequency,
          interval: s.interval,
        });
      }
      const amount = perOccurrence * expandOccurrences(s, from, dec31).length;

      const key = owner?.id ?? null;
      const entry = { accountId: account.id, kind: account.kind, source: s.source, amount };
      entriesByOwner.set(key, [...(entriesByOwner.get(key) ?? []), entry]);
    }

    joint[i] = sum(entriesByOwner.get(null) ?? []);

    for (const person of people) {
      const entries = entriesByOwner.get(person.id) ?? [];
      const hit = applyLimits(
        entries,
        matches.filter((m) => accountById.get(m.accountId)?.ownerId === person.id),
        accountById,
        {
          limits,
          age: year - person.birthYear,
          hsaFamily: person.hsaFamily,
          salary: salaryAfterRealGrowth(person.salary, person.salaryGrowthRate, i * 12),
          yearFraction,
        },
      );
      // Index 0 is only what is left of this year.
      if (i === 1) capped.push(...hit.map((group) => ({ personId: person.id, group })));

      const totals = byPerson.get(person.id)!;
      totals.ownContributions[i] = sum(entries.filter((e) => e.source !== "EMPLOYER_MATCH"));
      totals.pretaxContributions[i] = sum(entries.filter((e) => e.source === "EMPLOYEE_PRETAX"));
      totals.employerContributions[i] = sum(entries.filter((e) => e.source === "EMPLOYER_MATCH"));
    }
  }

  return { byPerson, joint, capped };
}
