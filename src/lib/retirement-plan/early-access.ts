// A rough check that money is reachable before 60. It never changes the retirement year or the odds.

import type { AccountKind } from "./account-kinds";
import { retirementYears, simulateBands, yearlySpendableFlows } from "./simulate";
import type { SimInput } from "./types";

export interface AccessAccount {
  ownerId: string | null;
  kind: AccountKind;
  governmental: boolean;
  balance: number;
  rothContributions: number;
  currentEmployer: boolean; // has an active schedule
}
export interface EarlyAccess {
  gap: number;
  fromYear: number;
  untilYear: number;
}

// Only birth years are known, so an account opens fully in the year its owner turns 60.
const OPEN_AGE = 60;
const SEPARATION_AGE = 55;
const EMPLOYER_PLANS: AccountKind[] = ["K401", "K403B", "TSP", "K401A"];

function reachable(
  input: SimInput,
  retireYears: Map<string, number>,
  account: AccessAccount,
  share: number,
  year: number,
) {
  const { kind } = account;
  if (kind === "BROKERAGE" || kind === "CASH" || kind === "OTHER") return share;

  const owner = input.people.find((p) => p.id === account.ownerId);
  if (owner) {
    if (year >= owner.birthYear + OPEN_AGE) return share;
    const retires = retireYears.get(owner.id);
    if (retires !== undefined && year >= retires) {
      if (kind === "K457B" && account.governmental) return share;
      const lateEnough = retires >= owner.birthYear + SEPARATION_AGE;
      if (account.currentEmployer && lateEnough && EMPLOYER_PLANS.includes(kind)) return share;
    }
  }
  return kind === "ROTH_IRA" ? Math.min(account.rothContributions, share) : 0;
}

export function earlyAccessGap(
  input: SimInput,
  accounts: AccessAccount[],
  shift: number,
): EarlyAccess | null {
  const retireYears = retirementYears(input, shift);
  const total = accounts.reduce((sum, a) => sum + a.balance, 0);
  if (retireYears.size === 0 || total <= 0) return null;
  const first = Math.max(input.startYear, Math.min(...retireYears.values()));
  // A partner who never works still has locked accounts, so check everyone's age.
  if (!input.people.some((p) => first < p.birthYear + OPEN_AGE)) return null;
  const balance =
    first > input.startYear
      ? simulateBands(input, shift)[first - 1 - input.startYear].p50
      : input.startingBalance;
  const flows = yearlySpendableFlows(input, shift);
  const allOpen = Math.max(...input.people.map((p) => p.birthYear + OPEN_AGE));

  let withdrawn = 0;
  let worst = 0;
  let fromYear: number | null = null;
  let untilYear = first;
  for (let year = first; year < allOpen && year - input.startYear < flows.length; year++) {
    withdrawn -= flows[year - input.startYear];
    const open = accounts.reduce(
      (sum, a) => sum + reachable(input, retireYears, a, (balance * a.balance) / total, year),
      0,
    );
    const short = withdrawn - open;
    if (short < 1) continue; // ignore rounding noise
    worst = Math.max(worst, short);
    fromYear ??= year;
    untilYear = year;
  }

  const gap = Math.round(worst / 1_000) * 1_000;
  return fromYear === null || gap < 1_000 ? null : { gap, fromYear, untilYear };
}
