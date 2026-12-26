import { describe, expect, it } from "vitest";
import { estimateBenefit, primaryBenefit, withEstimate } from "./ss-estimate";

describe("primaryBenefit", () => {
  // SSA's own example: maximum earnings since 22, turning 62 in 2027.
  it("matches SSA's published example", () => {
    expect(primaryBenefit(14_966, 2027)).toBeCloseTo(4_395.1, 0);
  });

  it("uses the closest year it knows", () => {
    expect(primaryBenefit(5_000, 2040)).toBe(primaryBenefit(5_000, 2027));
    expect(primaryBenefit(5_000, 2020)).toBe(primaryBenefit(5_000, 2026));
  });
});

describe("estimateBenefit", () => {
  it("counts a whole career at today's pay for someone just starting", () => {
    // 60,000 / 12 = 5,000: 0.9 x 1,286 + 0.32 x 3,714 = 2,345.88
    expect(estimateBenefit(2004, 60_000, 2026)).toBe(2_350);
  });

  it("assumes smaller pay in earlier years", () => {
    // Born 1960, full retirement at 67: 35 years, 1992 to 2026, averaging 43,717 a year.
    expect(estimateBenefit(1960, 60_000, 2026)).toBe(1_910);
  });

  it("stops counting pay over the taxable maximum", () => {
    // 184,500 / 12 = 15,375: 1,157.40 + 2,068.16 + 0.15 x 7,626
    expect(estimateBenefit(2004, 184_500, 2026)).toBe(4_370);
    expect(estimateBenefit(2004, 900_000, 2026)).toBe(4_370);
  });

  it.each([
    ["no salary", 1990, 0],
    ["a half-typed birth year", 19, 80_000],
    ["no birth year", 0, 80_000],
    ["a future birth year", 2030, 80_000],
    ["a birth year that isn't a number", NaN, 80_000],
  ])("has no answer for %s", (_, birthYear, salary) => {
    expect(estimateBenefit(birthYear, salary, 2026)).toBeNull();
  });
});

describe("withEstimate", () => {
  const blank = { birthYear: "2004", salary: "", ssMonthlyAtFra: "" };
  const change = (prev: typeof blank, patch: Partial<typeof blank>) => withEstimate(prev, patch, 2026);

  it("fills in the estimate and keeps it up to date", () => {
    const first = change(blank, { salary: "$60,000" });
    expect(first.ssMonthlyAtFra).toBe("2350");
    expect(change(first, { salary: "184,500" }).ssMonthlyAtFra).toBe("4370");
    expect(change(first, { salary: "0" }).ssMonthlyAtFra).toBe("");
  });

  it.each(["2,000", "0"])("never replaces an entered %s", (ssMonthlyAtFra) => {
    const typed = change(blank, { ssMonthlyAtFra });
    expect(change(typed, { salary: "60,000" }).ssMonthlyAtFra).toBe(ssMonthlyAtFra);
  });
});
