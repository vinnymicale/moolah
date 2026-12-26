import { describe, expect, it } from "vitest";
import { computeContributionLimits, computeMatch } from "./contribution-limits";
import type { AccountKind } from "./retirement-plan/account-kinds";
import type { ContributionRecord, YtdContributionRecord } from "./retirement-types";

const tiers = [
  { matchPercent: 100, upToPercentOfSalary: 3 },
  { matchPercent: 50, upToPercentOfSalary: 2 },
];

const contrib = (over: Partial<ContributionRecord> = {}): ContributionRecord => ({
  financialAccountId: "a1",
  date: new Date("2026-03-01T00:00:00.000Z"),
  amount: 1_000,
  source: "EMPLOYEE_PRETAX",
  ...over,
});

describe("computeMatch", () => {
  it("pays the full match when deferral covers every tier", () => {
    // 100% of 3% ($3,000) + 50% of 2% ($1,000) = $4,000 on a $100k salary.
    const r = computeMatch({ annualSalary: 100_000, annualDeferral: 20_000, tiers, annualCap: null });
    expect(r.maxAnnualMatch).toBe(4_000);
    expect(r.projectedMatch).toBe(4_000);
    expect(r.forfeited).toBe(0);
    expect(r.capturedPercent).toBe(100);
  });

  describe("materiality of the shortfall", () => {
    // 100% of 6% on this salary; payroll rounds each of 26 paychecks to the
    // cent, so a deferral genuinely set to 6% lands 12 cents short over a year.
    const sixPercent = [{ matchPercent: 100, upToPercentOfSalary: 6 }];

    it("does not flag a shortfall that rounding alone explains", () => {
      const r = computeMatch({
        annualSalary: 115_368,
        annualDeferral: Math.round((115_368 * 0.06) / 26 * 100) / 100 * 26,
        tiers: sixPercent,
        annualCap: null,
      });
      expect(r.forfeited).toBeGreaterThan(0);
      expect(r.forfeited).toBeLessThan(1);
      expect(r.forfeitureIsMaterial).toBe(false);
    });

    it("flags a shortfall worth acting on", () => {
      const r = computeMatch({
        annualSalary: 115_368,
        annualDeferral: 115_368 * 0.05,
        tiers: sixPercent,
        annualCap: null,
      });
      expect(r.forfeitureIsMaterial).toBe(true);
    });

    it("ignores a dollar-scale gap against a very large ceiling", () => {
      // $1.20 short of a $60,000 ceiling is noise, not advice.
      const r = computeMatch({
        annualSalary: 1_000_000,
        annualDeferral: 60_000 - 1.2,
        tiers: sixPercent,
        annualCap: null,
      });
      expect(r.forfeited).toBeGreaterThan(1);
      expect(r.forfeitureIsMaterial).toBe(false);
    });

    it("stays quiet when the match is fully captured", () => {
      const r = computeMatch({
        annualSalary: 100_000,
        annualDeferral: 20_000,
        tiers,
        annualCap: null,
      });
      expect(r.forfeitureIsMaterial).toBe(false);
    });
  });

  it("pays a partial match when deferral stops inside the first tier", () => {
    // Deferring 2% of salary earns 100% of that 2% = $2,000.
    const r = computeMatch({ annualSalary: 100_000, annualDeferral: 2_000, tiers, annualCap: null });
    expect(r.projectedMatch).toBe(2_000);
    expect(r.forfeited).toBe(2_000);
  });

  it("pays a partial match when deferral stops inside the second tier", () => {
    // 3% earns $3,000; the next 1% earns 50% of $1,000 = $500.
    const r = computeMatch({ annualSalary: 100_000, annualDeferral: 4_000, tiers, annualCap: null });
    expect(r.projectedMatch).toBe(3_500);
    expect(r.forfeited).toBe(500);
  });

  it("pays nothing when there is no deferral", () => {
    const r = computeMatch({ annualSalary: 100_000, annualDeferral: 0, tiers, annualCap: null });
    expect(r.projectedMatch).toBe(0);
    expect(r.forfeited).toBe(4_000);
    expect(r.capturedPercent).toBe(0);
  });

  it("respects an annual cap below the tiered maximum", () => {
    const r = computeMatch({ annualSalary: 100_000, annualDeferral: 20_000, tiers, annualCap: 2_500 });
    expect(r.maxAnnualMatch).toBe(2_500);
    expect(r.projectedMatch).toBe(2_500);
  });

  it("returns zeroes when salary is unset", () => {
    const r = computeMatch({ annualSalary: 0, annualDeferral: 5_000, tiers, annualCap: null });
    expect(r.maxAnnualMatch).toBe(0);
    expect(r.projectedMatch).toBe(0);
  });

  it("returns zeroes when there are no tiers", () => {
    const r = computeMatch({ annualSalary: 100_000, annualDeferral: 5_000, tiers: [], annualCap: null });
    expect(r.maxAnnualMatch).toBe(0);
    expect(r.projectedMatch).toBe(0);
    expect(r.forfeited).toBe(0);
    expect(r.capturedPercent).toBe(0);
  });
});

describe("computeContributionLimits", () => {
  const opts = {
    year: 2026,
    age: 35,
    accountKinds: new Map<string, AccountKind>([["a1", "K401"], ["ira1", "ROTH_IRA"]]),
    hsaFamily: false,
    annualSalary: 100_000,
    matchTiers: null,
    matchAnnualCap: null,
    annualDeferralPace: 0,
  };

  it("combines pre-tax and Roth deferrals against one limit", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [
        contrib({ amount: 5_000, source: "EMPLOYEE_PRETAX" }),
        contrib({ amount: 3_000, source: "EMPLOYEE_ROTH" }),
      ],
    });
    expect(r.electiveDeferral.used).toBe(8_000);
  });

  it("excludes employer match from the elective deferral limit", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [
        contrib({ amount: 5_000, source: "EMPLOYEE_PRETAX" }),
        contrib({ amount: 4_000, source: "EMPLOYER_MATCH" }),
      ],
    });
    expect(r.electiveDeferral.used).toBe(5_000);
  });

  it("counts employer match toward total additions", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [
        contrib({ amount: 5_000, source: "EMPLOYEE_PRETAX" }),
        contrib({ amount: 4_000, source: "EMPLOYER_MATCH" }),
      ],
    });
    expect(r.totalAdditions.used).toBe(9_000);
  });

  it("excludes rollovers from every limit", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [contrib({ amount: 50_000, source: "ROLLOVER" })],
    });
    expect(r.electiveDeferral.used).toBe(0);
    expect(r.totalAdditions.used).toBe(0);
  });

  it("counts only IRA-account contributions toward the IRA limit", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [
        contrib({ amount: 3_000, financialAccountId: "ira1", source: "EMPLOYEE_ROTH" }),
        contrib({ amount: 5_000, financialAccountId: "a1", source: "EMPLOYEE_PRETAX" }),
      ],
    });
    expect(r.ira.used).toBe(3_000);
  });

  it("ignores contributions from other years", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [
        contrib({ amount: 5_000, date: new Date("2025-06-01T00:00:00.000Z") }),
        contrib({ amount: 2_000, date: new Date("2026-06-01T00:00:00.000Z") }),
      ],
    });
    expect(r.electiveDeferral.used).toBe(2_000);
  });

  it("counts a contribution designated for an earlier tax year against that year", () => {
    // An IRA deposit made in Feb 2027 but designated for 2026 belongs to 2026.
    const r = computeContributionLimits({
      ...opts,
      contributions: [
        contrib({
          amount: 3_000,
          financialAccountId: "ira1",
          source: "EMPLOYEE_ROTH",
          date: new Date("2027-02-01T00:00:00.000Z"),
          taxYear: 2026,
        }),
      ],
    });
    expect(r.ira.used).toBe(3_000);
  });

  it("excludes a deposit dated this year but designated for the prior one", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [
        contrib({
          amount: 3_000,
          financialAccountId: "ira1",
          source: "EMPLOYEE_ROTH",
          date: new Date("2026-02-01T00:00:00.000Z"),
          taxYear: 2025,
        }),
      ],
    });
    expect(r.ira.used).toBe(0);
  });

  it("falls back to the deposit year when no tax year is designated", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [
        contrib({ amount: 2_000, date: new Date("2026-06-01T00:00:00.000Z"), taxYear: null }),
      ],
    });
    expect(r.electiveDeferral.used).toBe(2_000);
  });

  it("raises the limit and flags eligibility at the catch-up age", () => {
    const under = computeContributionLimits({ ...opts, age: 49, contributions: [] });
    const over = computeContributionLimits({ ...opts, age: 50, contributions: [] });
    expect(under.catchUpEligible).toBe(false);
    expect(over.catchUpEligible).toBe(true);
    expect(over.electiveDeferral.limit).toBeGreaterThan(under.electiveDeferral.limit);
  });

  it("never reports negative remaining headroom", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [contrib({ amount: 999_999, source: "EMPLOYEE_PRETAX" })],
    });
    expect(r.electiveDeferral.remaining).toBe(0);
    expect(r.electiveDeferral.percentUsed).toBe(100);
  });

  it("includes a match result only when tiers are configured", () => {
    const without = computeContributionLimits({ ...opts, contributions: [] });
    expect(without.match).toBeNull();

    const with_ = computeContributionLimits({ ...opts, matchTiers: tiers, contributions: [] });
    expect(with_.match).not.toBeNull();
    expect(with_.match!.maxAnnualMatch).toBe(4_000);
  });

  it("drives the employer match projection off the payroll pace, not YTD totals", () => {
    const r = computeContributionLimits({
      ...opts,
      matchTiers: tiers,
      annualDeferralPace: 20_000,
      contributions: [contrib({ amount: 500, source: "EMPLOYEE_PRETAX" })],
    });
    expect(r.match!.projectedMatch).toBe(4_000);
    expect(r.match!.forfeited).toBe(0);
  });

  it("reports no override when there are no YTD totals", () => {
    const r = computeContributionLimits({ ...opts, contributions: [contrib()] });
    expect(r.usesYtdOverride).toBe(false);
  });
});

describe("computeContributionLimits with hand-entered YTD totals", () => {
  const opts = {
    year: 2026,
    age: 35,
    accountKinds: new Map<string, AccountKind>([["a1", "K401"], ["ira1", "ROTH_IRA"]]),
    hsaFamily: false,
    annualSalary: 100_000,
    matchTiers: null,
    matchAnnualCap: null,
    annualDeferralPace: 0,
  };

  const ytd = (over: Partial<YtdContributionRecord> = {}): YtdContributionRecord => ({
    financialAccountId: "a1",
    amount: 1_000,
    source: "EMPLOYEE_PRETAX",
    ...over,
  });

  it("replaces logged contributions rather than adding to them", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [contrib({ amount: 5_000, source: "EMPLOYEE_PRETAX" })],
      ytdContributions: [ytd({ amount: 12_000, source: "EMPLOYEE_PRETAX" })],
    });
    expect(r.electiveDeferral.used).toBe(12_000);
    expect(r.usesYtdOverride).toBe(true);
  });

  it("combines pre-tax and Roth totals against one limit", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [],
      ytdContributions: [
        ytd({ amount: 9_000, source: "EMPLOYEE_PRETAX" }),
        ytd({ amount: 4_000, source: "EMPLOYEE_ROTH" }),
      ],
    });
    expect(r.electiveDeferral.used).toBe(13_000);
  });

  it("excludes employer match from deferrals but counts it in total additions", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [],
      ytdContributions: [
        ytd({ amount: 9_000, source: "EMPLOYEE_PRETAX" }),
        ytd({ amount: 4_000, source: "EMPLOYER_MATCH" }),
      ],
    });
    expect(r.electiveDeferral.used).toBe(9_000);
    expect(r.totalAdditions.used).toBe(13_000);
  });

  it("excludes rollover totals from every limit", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [],
      ytdContributions: [ytd({ amount: 50_000, source: "ROLLOVER" })],
    });
    expect(r.electiveDeferral.used).toBe(0);
    expect(r.totalAdditions.used).toBe(0);
  });

  it("counts only IRA-account totals toward the IRA limit", () => {
    const r = computeContributionLimits({
      ...opts,
      contributions: [],
      ytdContributions: [
        ytd({ amount: 4_000, financialAccountId: "ira1", source: "EMPLOYEE_ROTH" }),
        ytd({ amount: 9_000, financialAccountId: "a1", source: "EMPLOYEE_PRETAX" }),
      ],
    });
    expect(r.ira.used).toBe(4_000);
  });

  it("ignores YTD totals for the employer match, using the payroll pace instead", () => {
    const r = computeContributionLimits({
      ...opts,
      matchTiers: tiers,
      annualDeferralPace: 4_000,
      contributions: [contrib({ amount: 500, source: "EMPLOYEE_PRETAX" })],
      ytdContributions: [ytd({ amount: 20_000, source: "EMPLOYEE_PRETAX" })],
    });
    expect(r.match!.projectedMatch).toBe(3_500);
    expect(r.match!.forfeited).toBe(500);
  });
});

describe("computeContributionLimits by account kind", () => {
  const limitsFor = (kinds: [string, AccountKind][], contributions: ContributionRecord[], age = 35) =>
    computeContributionLimits({
      contributions,
      year: 2026,
      age,
      accountKinds: new Map(kinds),
      hsaFamily: false,
      annualSalary: 100_000,
      matchTiers: null,
      matchAnnualCap: null,
      annualDeferralPace: 0,
    });

  it("leaves the deferral limit alone for a Roth IRA deposit", () => {
    const r = limitsFor(
      [["ira1", "ROTH_IRA"]],
      [contrib({ financialAccountId: "ira1", source: "EMPLOYEE_ROTH" })],
    );
    expect(r.electiveDeferral.used).toBe(0);
    expect(r.totalAdditions.used).toBe(0);
    expect(r.ira.used).toBe(1_000);
  });

  it("keeps 457(b) money out of total additions", () => {
    const r = limitsFor(
      [["g", "K457B"], ["p", "K401A"]],
      [contrib({ financialAccountId: "g" }), contrib({ financialAccountId: "p", source: "EMPLOYER_MATCH" })],
    );
    expect(r.totalAdditions.used).toBe(1_000);
  });

  it("applies the 60-63 limit in the year someone turns 60", () => {
    expect(limitsFor([], [], 59).electiveDeferral.limit).toBe(32_500);
    expect(limitsFor([], [], 60).electiveDeferral.limit).toBe(35_750);
  });

  it("reports the other limits only when there is such an account", () => {
    const none = limitsFor([["a1", "K401"]], []);
    expect(none.hsa).toBeNull();
    expect(none.simple).toBeNull();
    expect(none.deferral457).toBeNull();

    const some = limitsFor(
      [["h", "HSA"], ["s", "SIMPLE_IRA"], ["g", "K457B"]],
      [
        contrib({ financialAccountId: "h", source: "EMPLOYER_MATCH" }),
        contrib({ financialAccountId: "s" }),
        contrib({ financialAccountId: "g" }),
      ],
    );
    expect(some.hsa).toMatchObject({ used: 1_000, limit: 4_400 });
    expect(some.simple!.used).toBe(1_000);
    expect(some.deferral457!.used).toBe(1_000);
    expect(some.electiveDeferral.used).toBe(0);
  });
});
