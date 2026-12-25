import type { ContributionSource } from "@/generated/prisma/enums";
import { computeMatch } from "../contribution-limits";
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
  if (limitGroup(e.kind) !== group || e.source === "EMPLOYER_MATCH") return false;
  return !(e.source === "AFTER_TAX" && isWorkplacePlan(e.kind));
}

const inGroup = (entries: Entry[], group: LimitGroup) =>
  entries.filter((e) => limitGroup(e.kind) === group);

/** Removes `excess` from a set of entries, taking employer money before the person's own. */
function trimEmployerFirst(entries: Entry[], excess: number) {
  const employer = entries.filter((e) => e.source === "EMPLOYER_MATCH");
  const own = entries.filter((e) => e.source !== "EMPLOYER_MATCH");
  const fromEmployer = Math.min(excess, sum(employer));
  if (fromEmployer > 0) scale(employer, 1 - fromEmployer / sum(employer));
  if (excess > fromEmployer) scale(own, 1 - (excess - fromEmployer) / sum(own));
}

interface PersonYear {
  personId: string;
  entries: Entry[];
  matches: OwnedMatch[];
  age: number;
  salary: number;
  hsaFamily: boolean;
  hit: Set<LimitGroup>;
}

interface YearContext {
  limits: YearLimits;
  yearFraction: number;
  accounts: Map<string, PlanAccount>;
}

/** Trims one person's year to every limit that is theirs alone, adding the match on the way. */
function applyPersonLimits(
  { entries, matches, age, salary, hit }: PersonYear,
  { limits, yearFraction, accounts }: YearContext,
) {
  // What already went in this year isn't known, so a part year gets that share of each cap.
  const prorated = (limit: number) => limit * yearFraction;
  const elective = prorated(electiveDeferralLimit(limits, age));
  const groupLimits: [LimitGroup, number][] = [
    ["deferral", elective],
    ["deferral457", elective],
    ["simple", prorated(simpleDeferralLimit(limits, age))],
    ["ira", prorated(iraLimit(limits, age))],
  ];
  for (const [group, limit] of groupLimits) {
    const members = entries.filter((e) => countsToward(e, group));
    const total = sum(members);
    if (total <= limit) continue;
    scale(members, limit / total);
    hit.add(group);
  }

  // SIMPLE deferrals also use up the 401(k) elective limit.
  const deferrals = inGroup(entries, "deferral").filter(isDeferral);
  const combined = sum(deferrals) + sum(inGroup(entries, "simple").filter(isDeferral));
  const overElective = Math.min(combined - elective, sum(deferrals));
  if (overElective > 0) {
    scale(deferrals, 1 - overElective / sum(deferrals));
    hit.add("deferral");
  }

  for (const match of matches) {
    const { projectedMatch } = computeMatch({
      // A partial first year only earns match on the pay still to come.
      annualSalary: salary * yearFraction,
      annualDeferral: sum(entries.filter((e) => e.accountId === match.accountId && isDeferral(e))),
      tiers: match.tiers,
      annualCap: match.annualCap === null ? null : prorated(match.annualCap),
    });
    if (projectedMatch > 0) {
      const { kind } = accounts.get(match.accountId)!;
      entries.push({ accountId: match.accountId, kind, source: "EMPLOYER_MATCH", amount: projectedMatch });
    }
  }

  const governmental = inGroup(entries, "deferral457");
  const over457 = sum(governmental) - elective;
  if (over457 > 0) {
    trimEmployerFirst(governmental, over457);
    hit.add("deferral457");
  }

  // 415(c) leaves extra room only for the catch-up deferrals that were actually made.
  const additions = [...inGroup(entries, "deferral"), ...inGroup(entries, "employer")];
  const catchUp = Math.max(
    0,
    sum(inGroup(entries, "deferral").filter(isDeferral)) - prorated(limits.electiveDeferral),
  );
  const overTotal = sum(additions) - (prorated(limits.totalAdditions) + catchUp);
  if (overTotal > 0) {
    trimEmployerFirst(additions, overTotal);
    hit.add("employer");
  }
}

/** Family HSA coverage is one limit between the people on it, plus each one's own catch-up. */
function applyHsaLimits(household: PersonYear[], { limits, yearFraction }: YearContext) {
  const trim = (person: PersonYear, total: number, allowed: number) => {
    if (total <= allowed) return;
    scale(inGroup(person.entries, "hsa"), allowed / total);
    person.hit.add("hsa");
  };
  const totalOf = (person: PersonYear) => sum(inGroup(person.entries, "hsa"));

  for (const person of household.filter((p) => !p.hsaFamily)) {
    trim(person, totalOf(person), hsaLimit(limits, person.age, false) * yearFraction);
  }

  const family = household
    .filter((p) => p.hsaFamily)
    .map((person) => {
      const total = totalOf(person);
      const catchUp = (hsaLimit(limits, person.age, true) - limits.hsaFamily) * yearFraction;
      return { person, total, catchUp, shared: Math.max(0, total - catchUp) };
    });
  const shared = family.reduce((total, p) => total + p.shared, 0);
  const sharedLimit = limits.hsaFamily * yearFraction;
  if (shared <= sharedLimit) return;
  for (const p of family) {
    trim(p.person, p.total, Math.min(p.total, p.catchUp) + p.shared * (sharedLimit / shared));
  }
}

// The order limits are reported in.
const GROUP_ORDER: LimitGroup[] = ["deferral", "deferral457", "simple", "ira", "hsa", "employer"];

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

    const context = { limits, yearFraction, accounts: accountById };
    const household: PersonYear[] = people.map((person) => ({
      personId: person.id,
      entries: entriesByOwner.get(person.id) ?? [],
      matches: matches.filter((m) => accountById.get(m.accountId)?.ownerId === person.id),
      age: year - person.birthYear,
      salary: salaryAfterRealGrowth(person.salary, person.salaryGrowthRate, i * 12),
      hsaFamily: person.hsaFamily,
      hit: new Set<LimitGroup>(),
    }));
    for (const person of household) applyPersonLimits(person, context);
    // Needs everyone's match in place, since family coverage is shared.
    applyHsaLimits(household, context);

    for (const { personId, entries, hit } of household) {
      // Index 0 is only what is left of this year.
      if (i === 1) {
        capped.push(...GROUP_ORDER.filter((g) => hit.has(g)).map((group) => ({ personId, group })));
      }

      const totals = byPerson.get(personId)!;
      totals.ownContributions[i] = sum(entries.filter((e) => e.source !== "EMPLOYER_MATCH"));
      totals.pretaxContributions[i] = sum(entries.filter((e) => e.source === "EMPLOYEE_PRETAX"));
      totals.employerContributions[i] = sum(entries.filter((e) => e.source === "EMPLOYER_MATCH"));
    }
  }

  return { byPerson, joint, capped };
}
