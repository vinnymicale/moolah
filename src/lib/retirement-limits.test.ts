import { describe, expect, it } from "vitest";
import {
  electiveDeferralLimit,
  getLimitsForYear,
  hsaLimit,
  iraLimit,
  KNOWN_LIMIT_YEARS,
  simpleDeferralLimit,
} from "./retirement-limits";

describe("getLimitsForYear", () => {
  it("returns exact limits for a known year without the fallback flag", () => {
    const year = KNOWN_LIMIT_YEARS[0];
    const { limits, isFallback } = getLimitsForYear(year);
    expect(isFallback).toBe(false);
    expect(limits.year).toBe(year);
    expect(limits.electiveDeferral).toBeGreaterThan(0);
  });

  it("falls back to the most recent known year for a future year", () => {
    const latest = Math.max(...KNOWN_LIMIT_YEARS);
    const { limits, isFallback } = getLimitsForYear(latest + 5);
    expect(isFallback).toBe(true);
    expect(limits.year).toBe(latest);
  });

  it("falls back to the earliest known year for a year before the table", () => {
    const earliest = Math.min(...KNOWN_LIMIT_YEARS);
    const { limits, isFallback } = getLimitsForYear(earliest - 5);
    expect(isFallback).toBe(true);
    expect(limits.year).toBe(earliest);
  });

  it("catch-up limits exceed the base limits", () => {
    const { limits } = getLimitsForYear(Math.max(...KNOWN_LIMIT_YEARS));
    expect(limits.electiveDeferralCatchUp).toBeGreaterThan(limits.electiveDeferral);
    expect(limits.iraCatchUp).toBeGreaterThan(limits.iraContribution);
  });

  it("total additions limit exceeds the elective deferral limit", () => {
    const { limits } = getLimitsForYear(Math.max(...KNOWN_LIMIT_YEARS));
    expect(limits.totalAdditions).toBeGreaterThan(limits.electiveDeferral);
  });

  it("falls back to the latest known year for one year past the newest known year", () => {
    const latest = Math.max(...KNOWN_LIMIT_YEARS);
    const { limits, isFallback } = getLimitsForYear(latest + 1);
    expect(isFallback).toBe(true);
    expect(limits.year).toBe(latest);
  });

  it("falls back to the earliest known year for one year before the oldest known year", () => {
    const earliest = Math.min(...KNOWN_LIMIT_YEARS);
    const { limits, isFallback } = getLimitsForYear(earliest - 1);
    expect(isFallback).toBe(true);
    expect(limits.year).toBe(earliest);
  });

  it("returns a frozen object that cannot be mutated to corrupt later lookups", () => {
    const year = KNOWN_LIMIT_YEARS[0];
    const { limits } = getLimitsForYear(year);
    expect(Object.isFrozen(limits)).toBe(true);

    const original = limits.electiveDeferral;
    expect(() => {
      // @ts-expect-error - verifying runtime immutability of a readonly field
      limits.electiveDeferral = -1;
    }).toThrow();

    const second = getLimitsForYear(year);
    expect(second.limits.electiveDeferral).toBe(original);
  });
});

describe("limits by age, 2027", () => {
  const { limits, isFallback } = getLimitsForYear(2027);

  it("is a known year", () => {
    expect(isFallback).toBe(false);
  });

  it.each([
    // age, elective deferral, SIMPLE, IRA
    [49, 25_500, 17_500, 7_500],
    [50, 34_000, 21_500, 8_600],
    [59, 34_000, 21_500, 8_600],
    [60, 37_250, 22_750, 8_600],
    [63, 37_250, 22_750, 8_600],
    [64, 34_000, 21_500, 8_600],
  ])("at age %i", (age, deferral, simple, ira) => {
    expect(electiveDeferralLimit(limits, age)).toBe(deferral);
    expect(simpleDeferralLimit(limits, age)).toBe(simple);
    expect(iraLimit(limits, age)).toBe(ira);
  });

  it.each([
    // age, self-only, family
    [49, 4_500, 9_000],
    [50, 4_500, 9_000],
    [54, 4_500, 9_000],
    [55, 5_500, 10_000],
    [59, 5_500, 10_000],
    [60, 5_500, 10_000],
    [63, 5_500, 10_000],
    [64, 5_500, 10_000],
  ])("HSA at age %i", (age, self, family) => {
    expect(hsaLimit(limits, age, false)).toBe(self);
    expect(hsaLimit(limits, age, true)).toBe(family);
  });
});

describe("limit table", () => {
  it.each([
    [2025, 23_500, 31_000, 34_750, 70_000, 7_000, 8_000, 16_500, 20_000, 21_750, 4_300, 8_550],
    [2026, 24_500, 32_500, 35_750, 72_000, 7_500, 8_600, 17_000, 21_000, 22_250, 4_400, 8_750],
    [2027, 25_500, 34_000, 37_250, 75_000, 7_500, 8_600, 17_500, 21_500, 22_750, 4_500, 9_000],
  ])("matches the published %i figures", (year, ...expected) => {
    const { limits } = getLimitsForYear(year);
    expect([
      limits.electiveDeferral,
      limits.electiveDeferralCatchUp,
      limits.electiveDeferralAge60To63,
      limits.totalAdditions,
      limits.iraContribution,
      limits.iraCatchUp,
      limits.simpleDeferral,
      limits.simpleCatchUp,
      limits.simpleAge60To63,
      limits.hsaSelf,
      limits.hsaFamily,
    ]).toEqual(expected);
    expect(limits.hsaCatchUp).toBe(1_000);
    expect(limits.hsaCatchUpAge).toBe(55);
  });
});
