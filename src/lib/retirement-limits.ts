// IRS contribution limits, keyed by tax year.
//
// These change every year, so they live here as data rather than being inlined
// into the limit math. An unknown year clamps to the nearest known year and
// reports isFallback so the UI can say "using YYYY limits" instead of quietly
// showing wrong headroom.
//
// Limits apply per person per year across all accounts, not per account: two
// 401k accounts at two employers share one elective-deferral limit.
//
// Verified against official IRS guidance:
// - 2025: Notice 2024-80, https://www.irs.gov/pub/irs-drop/n-24-80.pdf
// - 2026: Notice 2025-67, https://www.irs.gov/newsroom/401k-limit-increases-to-24500-for-2026-ira-limit-increases-to-7500
// - 2027: Notice 2026-66
// HSA limits: Rev. Proc. 2024-25 (2025), Rev. Proc. 2025-19 (2026) and
// Rev. Proc. 2026-24 (2027)

export interface YearLimits {
  readonly year: number;
  /** Combined employee pre-tax + Roth elective deferral limit (402(g)). */
  readonly electiveDeferral: number;
  /** Elective deferral limit including the age-50+ catch-up. */
  readonly electiveDeferralCatchUp: number;
  /** Elective deferral limit including the larger catch-up for ages 60-63. */
  readonly electiveDeferralAge60To63: number;
  /** Employee + employer combined annual additions limit (415(c)). */
  readonly totalAdditions: number;
  /** Traditional + Roth IRA combined contribution limit. */
  readonly iraContribution: number;
  /** IRA limit including the age-50+ catch-up. */
  readonly iraCatchUp: number;
  /** Age at which catch-up contributions become available. */
  readonly catchUpAge: number;
  /** SIMPLE plan deferral limit. */
  readonly simpleDeferral: number;
  /** SIMPLE limit including the age-50+ catch-up. */
  readonly simpleCatchUp: number;
  /** SIMPLE limit including the larger catch-up for ages 60-63. */
  readonly simpleAge60To63: number;
  /** HSA limit for self-only health coverage. */
  readonly hsaSelf: number;
  /** HSA limit for family health coverage. */
  readonly hsaFamily: number;
  /** Extra HSA amount on top of the base limit, not a total like the other catch-ups. */
  readonly hsaCatchUp: number;
  readonly hsaCatchUpAge: 55;
}

const LIMITS: readonly YearLimits[] = Object.freeze([
  Object.freeze({
    year: 2025,
    electiveDeferral: 23_500,
    electiveDeferralCatchUp: 31_000,
    electiveDeferralAge60To63: 34_750,
    totalAdditions: 70_000,
    iraContribution: 7_000,
    iraCatchUp: 8_000,
    catchUpAge: 50,
    simpleDeferral: 16_500,
    simpleCatchUp: 20_000,
    simpleAge60To63: 21_750,
    hsaSelf: 4_300,
    hsaFamily: 8_550,
    hsaCatchUp: 1_000,
    hsaCatchUpAge: 55,
  }),
  Object.freeze({
    year: 2026,
    electiveDeferral: 24_500,
    electiveDeferralCatchUp: 32_500,
    electiveDeferralAge60To63: 35_750,
    totalAdditions: 72_000,
    iraContribution: 7_500,
    iraCatchUp: 8_600,
    catchUpAge: 50,
    simpleDeferral: 17_000,
    simpleCatchUp: 21_000,
    simpleAge60To63: 22_250,
    hsaSelf: 4_400,
    hsaFamily: 8_750,
    hsaCatchUp: 1_000,
    hsaCatchUpAge: 55,
  }),
  Object.freeze({
    year: 2027,
    electiveDeferral: 25_500,
    electiveDeferralCatchUp: 34_000,
    electiveDeferralAge60To63: 37_250,
    totalAdditions: 75_000,
    iraContribution: 7_500,
    iraCatchUp: 8_600,
    catchUpAge: 50,
    simpleDeferral: 17_500,
    simpleCatchUp: 21_500,
    simpleAge60To63: 22_750,
    hsaSelf: 4_500,
    hsaFamily: 9_000,
    hsaCatchUp: 1_000,
    hsaCatchUpAge: 55,
  }),
]);

export const KNOWN_LIMIT_YEARS: readonly number[] = Object.freeze(LIMITS.map((l) => l.year));

/**
 * Look up limits for a tax year. Years outside the table clamp to the nearest
 * known year with isFallback set, so callers can surface that the figures are
 * approximate rather than silently reporting wrong headroom.
 */
export function getLimitsForYear(year: number): { limits: Readonly<YearLimits>; isFallback: boolean } {
  const exact = LIMITS.find((l) => l.year === year);
  if (exact) return { limits: exact, isFallback: false };

  const sorted = [...LIMITS].sort((a, b) => a.year - b.year);
  const earliest = sorted[0];
  const latest = sorted[sorted.length - 1];
  return { limits: year < earliest.year ? earliest : latest, isFallback: true };
}

// Every age below is the age reached by the end of the tax year, which is how
// the IRS decides catch-up eligibility.

function byDeferralAge(
  age: number,
  catchUpAge: number,
  limit: { base: number; catchUp: number; age60To63: number },
): number {
  if (age >= 60 && age <= 63) return limit.age60To63;
  return age >= catchUpAge ? limit.catchUp : limit.base;
}

export function electiveDeferralLimit(limits: YearLimits, age: number): number {
  return byDeferralAge(age, limits.catchUpAge, {
    base: limits.electiveDeferral,
    catchUp: limits.electiveDeferralCatchUp,
    age60To63: limits.electiveDeferralAge60To63,
  });
}

export function simpleDeferralLimit(limits: YearLimits, age: number): number {
  return byDeferralAge(age, limits.catchUpAge, {
    base: limits.simpleDeferral,
    catchUp: limits.simpleCatchUp,
    age60To63: limits.simpleAge60To63,
  });
}

export function iraLimit(limits: YearLimits, age: number): number {
  return age >= limits.catchUpAge ? limits.iraCatchUp : limits.iraContribution;
}

export function hsaLimit(limits: YearLimits, age: number, family: boolean): number {
  const base = family ? limits.hsaFamily : limits.hsaSelf;
  return age >= limits.hsaCatchUpAge ? base + limits.hsaCatchUp : base;
}
