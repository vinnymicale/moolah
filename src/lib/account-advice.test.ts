import { describe, it, expect } from "vitest";
import { buildAccountAdvice, rothIncomeLimits, type AdviceInput } from "./account-advice";
import type { MatchResult } from "./contribution-limits";
import { KNOWN_LIMIT_YEARS } from "./retirement-limits";

function base(over: Partial<AdviceInput> = {}): AdviceInput {
  return {
    age: 35,
    currentIncome: 90_000,
    retirementIncome: 72_000,
    filingStatus: "SINGLE",
    taxYear: 2026,
    annualContribution: 10_000,
    match: null,
    hasWorkplacePlan: true,
    hasIra: true,
    ...over,
  };
}

function match(over: Partial<MatchResult> = {}): MatchResult {
  return {
    maxAnnualMatch: 4_500,
    projectedMatch: 4_500,
    forfeited: 0,
    forfeitureIsMaterial: false,
    capturedPercent: 100,
    deferralPercentToMaxMatch: 6,
    currentDeferralPercent: 6,
    tiers: [],
    ...over,
  };
}

describe("buildAccountAdvice", () => {
  it("puts an unclaimed employer match ahead of everything else", () => {
    const advice = buildAccountAdvice(
      base({ match: match({ projectedMatch: 2_250, forfeited: 2_250, forfeitureIsMaterial: true, currentDeferralPercent: 3 }) }),
    );
    expect(advice.steps[0].key).toBe("match");
    expect(advice.steps[0].priority).toBe("critical");
    expect(advice.steps[0].amount).toBe(2_250);
    expect(advice.steps[0].title).toContain("6.0%");
  });

  it("does not nag when the shortfall is only payroll rounding", () => {
    // forfeited is a few cents but forfeitureIsMaterial is false.
    const advice = buildAccountAdvice(base({ match: match({ forfeited: 0.04 }) }));
    expect(advice.steps[0].key).toBe("match-ok");
    expect(advice.steps.some((s) => s.key === "match")).toBe(false);
  });

  it("leans Roth in a low bracket regardless of the retirement rate", () => {
    const advice = buildAccountAdvice(base({ currentIncome: 38_000, retirementIncome: 30_400, annualContribution: 2_000 }));
    expect(advice.currentMarginalRate).toBe(12);
    expect(advice.lean).toBe("ROTH");
    expect(advice.leanReason).toMatch(/tax-free growth/i);
  });

  it("leans traditional at a high marginal rate", () => {
    const advice = buildAccountAdvice(base({ currentIncome: 260_000, retirementIncome: 208_000, age: 45, annualContribution: 10_000 }));
    expect(advice.currentMarginalRate).toBeGreaterThanOrEqual(32);
    expect(advice.lean).toBe("TRADITIONAL");
  });

  it("splits when today's rate and the retirement rate are close", () => {
    const advice = buildAccountAdvice(base({ currentIncome: 90_000, retirementIncome: 85_500 }));
    expect(advice.lean).toBe("SPLIT");
    expect(advice.leanReason).toMatch(/hedge/i);
  });

  it("reads the retirement rate from the income it is given, not from salary", () => {
    const low = buildAccountAdvice(base({ retirementIncome: 30_000 }));
    const high = buildAccountAdvice(base({ retirementIncome: 300_000 }));
    expect(low.projectedRetirementRate).toBe(12);
    expect(high.projectedRetirementRate).toBe(35);
    expect(high.lean).toBe("ROTH");
  });

  it("nudges a young saver off a middling traditional lean toward a split", () => {
    const advice = buildAccountAdvice(base({ age: 26, currentIncome: 120_000, retirementIncome: 48_000 }));
    expect(advice.lean).toBe("SPLIT");
    expect(advice.leanReason).toMatch(/26/);
  });

  it("routes the IRA step to traditional once Roth is phased out", () => {
    const advice = buildAccountAdvice(base({ currentIncome: 200_000, age: 45 }));
    expect(advice.rothIraPhasedOut).toBe(true);
    const ira = advice.steps.find((s) => s.key === "ira")!;
    expect(ira.lean).toBe("TRADITIONAL");
    expect(ira.detail).toMatch(/phased out/i);
  });

  it("flags a partial phase-out without forcing traditional", () => {
    const advice = buildAccountAdvice(base({ currentIncome: 160_000, age: 45 }));
    expect(advice.rothIraPhasedOut).toBe(false);
    expect(advice.steps.find((s) => s.key === "ira")!.detail).toMatch(/phase-out range/i);
  });

  it("reports 401k headroom against the plain limit", () => {
    const advice = buildAccountAdvice(base({ annualContribution: 10_000 }));
    const fill = advice.steps.find((s) => s.key === "401k-fill")!;
    expect(fill.amount).toBe(14_500); // 24,500 - 10,000 for 2026
    expect(fill.detail).toContain("24,500");
  });

  it("uses the catch-up limit and calls it out past 50", () => {
    const advice = buildAccountAdvice(base({ age: 55, annualContribution: 10_000 }));
    expect(advice.steps.find((s) => s.key === "401k-fill")!.amount).toBe(22_500); // 32,500 - 10,000
    expect(advice.steps.some((s) => s.key === "catch-up")).toBe(true);
    expect(advice.steps.find((s) => s.key === "ira")!.amount).toBe(8_600);
  });

  it("uses the higher limit for ages 60 to 63, as the limit bars do", () => {
    const advice = buildAccountAdvice(base({ age: 61, annualContribution: 10_000 }));
    expect(advice.steps.find((s) => s.key === "401k-fill")!.amount).toBe(25_750); // 35,750 - 10,000
    expect(advice.steps.find((s) => s.key === "catch-up")!.detail).toContain("35,750");
  });

  it("says so when the deferral is already maxed", () => {
    const advice = buildAccountAdvice(base({ annualContribution: 24_500 }));
    expect(advice.steps.some((s) => s.key === "401k-fill")).toBe(false);
    expect(advice.steps.find((s) => s.key === "401k-maxed")!.detail).toMatch(/brokerage/i);
  });

  it("recommends an IRA when there's no workplace plan", () => {
    const advice = buildAccountAdvice(base({ hasWorkplacePlan: false, hasIra: false }));
    expect(advice.steps.some((s) => s.key === "ira")).toBe(true);
    expect(advice.steps.some((s) => s.key.startsWith("401k"))).toBe(false);
  });

  it("skips the IRA step for someone with only a workplace plan on file", () => {
    const advice = buildAccountAdvice(base({ hasIra: false }));
    expect(advice.steps.some((s) => s.key === "ira")).toBe(false);
  });

  it("holds off on a verdict when salary is unknown", () => {
    const advice = buildAccountAdvice(base({ currentIncome: 0, annualContribution: 0 }));
    expect(advice.lean).toBe("SPLIT");
    expect(advice.leanReason).toMatch(/salary/i);
  });

  it.each([
    ["SINGLE", 165_000, 173_000],
    ["HEAD_OF_HOUSEHOLD", 165_000, 173_000],
    ["MARRIED_JOINT", 255_000, 260_000],
    ["MARRIED_SEPARATE", 5_000, 10_000],
  ] as const)("uses the 2027 Roth IRA income limits for %s", (filingStatus, partial, end) => {
    const advise = (currentIncome: number) =>
      buildAccountAdvice(base({ taxYear: 2027, age: 45, filingStatus, currentIncome }));
    expect(advise(partial).steps.find((s) => s.key === "ira")!.detail).toContain("inside the 2027 Roth phase-out range");
    expect(advise(end - 1).rothIraPhasedOut).toBe(false);
    expect(advise(end)).toMatchObject({ rothIraPhasedOut: true, isFallbackYear: false });
  });

  // One table can be updated for a new year without the other.
  it("has Roth IRA income limits for every year with contribution limits, or says it doesn't", () => {
    for (const year of KNOWN_LIMIT_YEARS) expect(rothIncomeLimits(year, "SINGLE").isFallback).toBe(false);
    expect(rothIncomeLimits(2099, "SINGLE")).toMatchObject({ start: 158_000, isFallback: true });
    expect(rothIncomeLimits(2020, "SINGLE")).toMatchObject({ start: 150_000, isFallback: true });
  });

  it("says where to add a missing salary", () => {
    expect(buildAccountAdvice(base({ currentIncome: 0 })).leanReason).toMatch(/^Add a salary under People /);
  });

  it("marks a tax year outside the tables as a fallback", () => {
    expect(buildAccountAdvice(base({ taxYear: 2099 })).isFallbackYear).toBe(true);
    expect(buildAccountAdvice(base({ taxYear: 2026 })).isFallbackYear).toBe(false);
  });
});
