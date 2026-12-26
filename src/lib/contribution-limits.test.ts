import { describe, expect, it } from "vitest";
import { computeMatch } from "./contribution-limits";

const tiers = [
  { matchPercent: 100, upToPercentOfSalary: 3 },
  { matchPercent: 50, upToPercentOfSalary: 2 },
];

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
