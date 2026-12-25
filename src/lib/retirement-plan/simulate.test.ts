import { describe, expect, it } from "vitest";
import { federalIncomeTax } from "@/lib/tax-brackets";
import { input, item, person } from "./fixtures";
import { lastYear, retirementYears, simulateBands, simulateOdds, yearlyCashFlows } from "./simulate";
import type { SimInput } from "./types";

const p50 = (i: SimInput, shift = 0) => simulateBands(i, shift).map((b) => Math.round(b.p50));

describe("simulate", () => {
  it("matches a hand-worked plan with no growth", () => {
    // Withdrawal: (30,000 + 1,000) x 1.1 = 34,100.
    expect(p50(input({ people: [person()] }))).toEqual([110000, 120000, 85900, 51800, 17700]);
    expect(simulateOdds(input({ people: [person()] }), 0)).toBe(100);
  });
  it("grows before contributions and after withdrawals", () => {
    expect(p50(input({ people: [person()], expectedReturn: 10 }))).toEqual([120000, 142000, 118690, 93049, 64844]);
  });
  it("fails when the money runs out", () => {
    expect(simulateOdds(input({ people: [person()], annualSpending: 36000 }), 0)).toBe(0);
  });
  it("pays no Social Security before the claiming age", () => {
    const flows = yearlyCashFlows(input({ planToAge: 70, people: [person({ ssMonthlyAtFra: 2000 })] }), 0);
    expect(flows[2033 - 2027]).toBeCloseTo(-33000, 6); // 66, past the before-65 cost
    expect(flows[2034 - 2027]).toBeCloseTo(-6600, 6);  // (30,000 - 24,000) x 1.1
  });
  it("switches healthcare at 65 and grows it faster than inflation", () => {
    const i = input({ planToAge: 70, healthcareGrowth: 10, people: [person({ healthcareFrom65: 2000 })] });
    expect(yearlyCashFlows(i, 0)[2]).toBeCloseTo(-(30000 + 1000 * 1.1 ** 2) * 1.1, 6);
    expect(yearlyCashFlows(i, 0)[5]).toBeCloseTo(-(30000 + 2000 * 1.1 ** 5) * 1.1, 6);
  });
  it("does not treat a partner without a salary as retired", () => {
    const home = person({ id: "b", birthYear: 1968, retireAge: 60, salary: 0, ownContributions: [] });
    const i = input({ people: [person(), home] });
    expect(yearlyCashFlows(i, 0).slice(0, 2)).toEqual([10000, 10000]);
    expect(yearlyCashFlows(i, 0)[2]).toBeCloseTo(-35200, 6); // healthcare for both
  });
  it("lets a working partner's pay and coverage come first", () => {
    const working = person({ id: "b", birthYear: 1972, retireAge: 65 });
    const covered = input({ planToAge: 70, people: [person(), working] });
    expect(yearlyCashFlows(covered, 0)[2]).toBe(10000);
    const costly = { ...covered, annualSpending: 90000 };
    expect(yearlyCashFlows({ ...costly, partnerCoverage: false }, 0)[2])
      .toBeCloseTo(yearlyCashFlows(costly, 0)[2] - 1100, 6);
  });
  it("keeps the gap between people and never moves into the past", () => {
    const i = input({ people: [person(), person({ id: "b", retireAge: 65 })] });
    expect([...retirementYears(i, 1).values()]).toEqual([2030, 2033]);
    expect([...retirementYears(i, -20).values()]).toEqual([2027, 2027]);
  });
  it("leaves an already retired person fixed", () => {
    const i = input({ people: [person({ retireAge: 55 }), person({ id: "b" })] });
    expect(retirementYears(i, 3).get("a")).toBe(2022);
  });
  it("counts dated costs only after the first retirement", () => {
    const i = input({ people: [person()], items: [item({ end: { type: "year", year: 2029 } })] });
    expect(yearlyCashFlows(i, 0).map(Math.round)).toEqual([10000, 10000, -39600, -34100, -34100]);
  });
  it("invests a windfall instead of losing it", () => {
    const gift = item({ kind: "income", annualAmount: 100000, start: { type: "year", year: 2030 }, end: { type: "years", count: 1 } });
    expect(Math.round(yearlyCashFlows(input({ people: [person()], items: [gift] }), 0)[3])).toBe(69000);
  });
  it("starts a pension with retirement and erodes it without inflation protection", () => {
    const pension = item({ kind: "income", annualAmount: 11000, personId: "a", start: { type: "retirement" }, inflationLinked: false });
    const flows = yearlyCashFlows(input({ people: [person()], items: [pension], inflationRate: 10, expectedReturn: 10 }), 0);
    expect(flows[2]).toBeCloseTo(-22000, 6);
    expect(flows[3]).toBeCloseTo(-23100, 6);
  });

  it("runs to the year the youngest person reaches the plan-to age", () => {
    const i = input({ people: [person(), person({ id: "b", birthYear: 1972 })] });
    expect(lastYear(i)).toBe(2036);
    expect(simulateBands(i, 0).map((b) => b.year)).toHaveLength(10);
  });

  it("counts a balance that ends at exactly zero as success", () => {
    const i = input({ startingBalance: 82_300, people: [person()] });
    expect(simulateOdds(i, 0)).toBe(100);
    expect(simulateOdds({ ...i, startingBalance: 82_200 }, 0)).toBe(0);
  });

  it("takes savings-affecting costs out before anyone retires", () => {
    const i = input({ people: [person()], items: [item({ affectsSavings: true })] });
    expect(yearlyCashFlows(i, 0)[0]).toBe(5000);
  });

  it("ignores disabled items and ones naming a missing person", () => {
    const base = input({ people: [person()] });
    const items = [item({ enabled: false, affectsSavings: true }), item({ personId: "gone", affectsSavings: true })];
    expect(yearlyCashFlows({ ...base, items }, 0)).toEqual(yearlyCashFlows(base, 0));
  });

  it("zeroes every contribution when contributing stops", () => {
    const i = input({
      people: [person({ employerContributions: [3000] })],
      jointContributions: [2000],
      extraMonthlySavings: 100,
    });
    expect(yearlyCashFlows(i, 0)[0]).toBe(16200);
    expect(yearlyCashFlows({ ...i, stopContributing: true }, 0)[0]).toBe(0);
  });

  it("prorates the first withdrawal", () => {
    const i = input({ people: [person({ retireAge: 60 })], firstYearFraction: 0.5 });
    expect(yearlyCashFlows(i, 0)[0]).toBeCloseTo(-34100 / 2, 6);
    expect(yearlyCashFlows(i, 0)[1]).toBeCloseTo(-34100, 6);
  });

  it("does not prorate contributions a second time", () => {
    // Half a year of pay and pre-tax savings, with the contributions already cut to match.
    const working = person({
      id: "b",
      birthYear: 1972,
      retireAge: 65,
      ownContributions: [5000],
      pretaxContributions: [4000],
    });
    const i = input({ people: [person({ retireAge: 60 }), working], firstYearFraction: 0.5, annualSpending: 90000 });
    const tax = federalIncomeTax({ grossIncome: 52000, filingStatus: "SINGLE", year: 2027 });
    const takeHome = (60000 * (1 - 0.0765) - tax) / 2 - 5000;
    expect(yearlyCashFlows(i, 0)[0]).toBeCloseTo(5000 - (45000 - takeHome) * 1.1, 6);
  });

  it("survives a first year with no months left", () => {
    const i = input({ people: [person({ retireAge: 60 }), person({ id: "b", retireAge: 65 })], firstYearFraction: 0 });
    expect(yearlyCashFlows(i, 0).every(Number.isFinite)).toBe(true);
  });

  it("stays consistent across volatile markets", () => {
    const household = input({
      startingBalance: 400_000,
      expectedReturn: 7,
      inflationRate: 3,
      volatility: 12,
      planToAge: 95,
      people: [
        person({ ssMonthlyAtFra: 2000 }),
        person({ id: "b", birthYear: 1972 }),
        person({ id: "c", birthYear: 1975, salary: 0, ownContributions: [] }),
      ],
    });
    expect(simulateOdds(household, 0)).toBe(simulateOdds(household, 0));
    expect(simulateBands(household, 0)).toEqual(simulateBands(household, 0));
    for (const band of simulateBands(household, 0)) {
      expect(band.p10).toBeLessThanOrEqual(band.p50);
      expect(band.p50).toBeLessThanOrEqual(band.p90);
    }

    const bySavings = [0, 500, 1000].map((extraMonthlySavings) =>
      simulateOdds({ ...household, extraMonthlySavings }, 0),
    );
    expect(bySavings).toEqual([...bySavings].sort((a, b) => a - b));
    const bySpending = [30_000, 40_000, 50_000].map((annualSpending) =>
      simulateOdds({ ...household, annualSpending }, 0),
    );
    expect(bySpending).toEqual([...bySpending].sort((a, b) => b - a));
    // Guards against the checks above passing because every case is 0 or 100.
    expect(bySpending[0]).toBeGreaterThan(bySpending[2]);
  });
});
