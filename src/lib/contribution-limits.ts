// Employer match capture, and which year a contribution counts toward.

import type { ContributionRecord, MatchTier } from "./retirement-types";

export interface MatchResult {
  /** Match ceiling for the year: what fully filling every tier would earn, capped by annualCap if set. */
  maxAnnualMatch: number;
  /** Match earned at the current deferral pace. */
  projectedMatch: number;
  /** maxAnnualMatch - projectedMatch: free money left on the table. */
  forfeited: number;
  /**
   * Whether the shortfall is worth acting on. Payroll rounds each deferral to
   * the cent, so a deferral set to exactly the match threshold still lands a few
   * cents under it over a year. That is not money left on the table, and telling
   * someone to raise a 6% deferral to 6% reads as a bug. Consumers should gate
   * on this rather than `forfeited > 0`.
   */
  forfeitureIsMaterial: boolean;
  capturedPercent: number;
  /** Deferral, as a percent of salary, that fully fills every tier of the formula. */
  deferralPercentToMaxMatch: number;
  /** Current deferral as a percent of salary, for comparison against deferralPercentToMaxMatch. */
  currentDeferralPercent: number;
  tiers: MatchTier[];
}

/**
 * Which year a contribution counts toward: its explicit designation when set,
 * otherwise the year it was deposited.
 */
export function taxYearOf(c: ContributionRecord): number {
  return c.taxYear ?? c.date.getUTCFullYear();
}

/**
 * Employer match earned at a given annual deferral, under a tiered formula.
 *
 * Tiers are consumed in order: "100% of the first 3%, then 50% of the next 2%"
 * is two tiers, each expressed as a share of salary. A deferral that stops
 * partway through a tier earns a proportional share of that tier.
 */
export function computeMatch({
  annualSalary,
  annualDeferral,
  tiers,
  annualCap,
}: {
  annualSalary: number;
  annualDeferral: number;
  tiers: MatchTier[];
  annualCap: number | null;
}): MatchResult {
  if (annualSalary <= 0 || tiers.length === 0) {
    return {
      maxAnnualMatch: 0,
      projectedMatch: 0,
      forfeited: 0,
      forfeitureIsMaterial: false,
      capturedPercent: 0,
      deferralPercentToMaxMatch: 0,
      currentDeferralPercent: 0,
      tiers,
    };
  }

  let maxMatch = 0;
  let earnedMatch = 0;
  let salaryConsumed = 0;
  let salaryPercentConsumed = 0;

  for (const tier of tiers) {
    const tierDollars = (annualSalary * tier.upToPercentOfSalary) / 100;
    maxMatch += (tierDollars * tier.matchPercent) / 100;

    // How much of this tier the actual deferral reaches into.
    const deferralIntoTier = Math.max(0, Math.min(tierDollars, annualDeferral - salaryConsumed));
    earnedMatch += (deferralIntoTier * tier.matchPercent) / 100;
    salaryConsumed += tierDollars;
    salaryPercentConsumed += tier.upToPercentOfSalary;
  }

  if (annualCap !== null) {
    maxMatch = Math.min(maxMatch, annualCap);
    earnedMatch = Math.min(earnedMatch, annualCap);
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  const forfeited = round(Math.max(0, maxMatch - earnedMatch));

  // A shortfall has to survive being written down before it's worth a warning:
  // at least a dollar, and at least a tenth of a percent of the ceiling. Below
  // that the banner would round the gap to $0 and the two deferral percentages
  // to the same number, which reads as a bug rather than as advice.
  const forfeitureIsMaterial = forfeited >= 1 && (maxMatch <= 0 || forfeited / maxMatch >= 0.001);

  return {
    maxAnnualMatch: round(maxMatch),
    projectedMatch: round(earnedMatch),
    forfeited,
    forfeitureIsMaterial,
    capturedPercent: maxMatch > 0 ? (earnedMatch / maxMatch) * 100 : 0,
    deferralPercentToMaxMatch: salaryPercentConsumed,
    currentDeferralPercent: (annualDeferral / annualSalary) * 100,
    tiers,
  };
}
