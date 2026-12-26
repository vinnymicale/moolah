import { describe, expect, it } from "vitest";

import {
  agesIn,
  answerPlan,
  assumptionLine,
  extraMonthlyFor,
  formatOdds,
  stopsBeforeClaiming,
  shownShift,
  yearStrip,
  type PlanAnswer,
} from "./answer";
import { input, person } from "./fixtures";
import { simulateOdds } from "./simulate";

const everyYear = (amount: number) => Array<number>(100).fill(amount);
const oneWorker = () => input({ people: [person()], annualSpending: 36000 });
const volatile = () =>
  input({
    people: [person()],
    startingBalance: 500_000,
    annualSpending: 36000,
    expectedReturn: 5,
    volatility: 12,
    planToAge: 95,
  });
// Born 1950 and working to 80: every candidate year is past the youngest's 75th.
const lateWorker = () =>
  input({ people: [person({ birthYear: 1950, retireAge: 80 })], annualSpending: 36000, planToAge: 95 });
// One partner retired, the other can't cover a large extra saving from their pay.
const onePayCheck = () =>
  input({
    people: [
      person({ retireAge: 60, ssMonthlyAtFra: 2_000, ownContributions: everyYear(0) }),
      person({ id: "b", name: "Blair", birthYear: 1972, retireAge: 75, ssMonthlyAtFra: 2_000 }),
    ],
    annualSpending: 60_000,
    filingStatus: "MARRIED_JOINT",
    expectedReturn: 7,
    inflationRate: 2.5,
    volatility: 12,
    planToAge: 95,
  });
const longPlan = () => input({ people: [person({ birthYear: 1990 })], annualSpending: 36000 });

describe("formatOdds", () => {
  it("rounds odds down so 84.6 never reads as safe", () => {
    expect(formatOdds(84.6)).toBe("84%");
    expect(formatOdds(99.9)).toBe("99%");
    expect(formatOdds(100)).toBe("100%");
  });

  it("does not lose a point to binary rounding", () => {
    expect(formatOdds((1450 / 5000) * 100)).toBe("29%");
  });
});

describe("answerPlan", () => {
  it("finds the first year at or above 85", () => {
    const a = answerPlan(oneWorker());
    expect(a.state).toMatchObject({ kind: "safe", year: 2030, shift: 1 });
    expect(a.planned).toMatchObject({ year: 2029, odds: 0 });
    expect(a.cautious).toBeNull(); // the headline year is already certain
    expect(a.extraMonthlyForPlanned).toBe(100); // 122,100 needed, 120,000 saved, 24 months
  });

  it("lists every year until the youngest turns 75", () => {
    const { years } = answerPlan({ ...oneWorker(), planToAge: 95 });
    expect(years[0]).toMatchObject({ year: 2027, shift: -2 });
    expect(years[years.length - 1]).toMatchObject({ year: 2042, shift: 13 });
    expect(years).toHaveLength(16);
  });

  it("measures the shift from the last earner", () => {
    const people = [person(), person({ id: "b", name: "Blair", retireAge: 65 })];
    const a = answerPlan(input({ people, planToAge: 95 }));
    expect(a.planned).toMatchObject({ year: 2032, shift: 0 });
    expect(a.years[0]).toMatchObject({ year: 2027, shift: -5 });
  });

  it("says now when the savings already cover it", () => {
    const a = answerPlan(input({ people: [person()], startingBalance: 1_000_000 }));
    expect(a.state).toEqual({ kind: "now", odds: 100 });
    expect(a.cautious).toBeNull();
    expect(a.extraMonthlyForPlanned).toBeNull();
  });

  it("reports odds alone when everyone has retired", () => {
    const a = answerPlan(input({ people: [person({ retireAge: 55 })] }));
    expect(a.state.kind).toBe("retired");
    expect(a.years).toEqual([]);
    expect(a.planned).toBeNull();
    expect(a.cautious).toBeNull();
    expect(a.extraMonthlyForPlanned).toBeNull();
  });

  it("names the missing field", () => {
    expect(answerPlan(input({ people: [person()], annualSpending: 0 })).state).toEqual({
      kind: "missing",
      field: "spending",
    });
    expect(answerPlan(input({ people: [] })).state).toEqual({ kind: "missing", field: "people" });
    expect(answerPlan(input({ people: [person({ salary: 0 })] })).state).toEqual({
      kind: "missing",
      field: "salary",
    });
  });

  it("gives the best year when no year is safe", () => {
    const a = answerPlan(input({ people: [person()], annualSpending: 500_000, planToAge: 95 }));
    // Every year ties at zero, so the latest one is reported.
    expect(a.state).toEqual({ kind: "none", bestYear: 2042, shift: 13, bestOdds: 0, extraMonthly: null });
    expect(a.cautious).toBeNull();
    expect(a.extraMonthlyForPlanned).toBeNull();
  });

  it("never offers a year past the end of the plan", () => {
    const a = answerPlan(
      input({
        people: [person({ birthYear: 1987, retireAge: 65, ownContributions: everyYear(0) })],
        startingBalance: 0,
        annualSpending: 200_000,
        planToAge: 70,
      }),
    );
    expect(a.state.kind).toBe("none");
    expect(a.years[a.years.length - 1].year).toBe(2056);
  });

  it("has no planned odds when the planned year is past the end of the plan", () => {
    const a = answerPlan(
      input({ people: [person({ birthYear: 1987, retireAge: 72 })], annualSpending: 36000, planToAge: 70 }),
    );
    expect(a.planned).toBeNull();
    expect(a.extraMonthlyForPlanned).toBeNull();
    expect(a.years[a.years.length - 1].year).toBe(2056);
  });

  it("runs to the planned year when that is after the youngest turns 75", () => {
    const a = answerPlan(
      input({
        people: [person({ retireAge: 80, salary: 100_000, ownContributions: everyYear(60_000) })],
        startingBalance: 0,
        annualSpending: 60_000,
        planToAge: 95,
      }),
    );
    expect(a.state.kind).toBe("safe");
    expect(a.years[a.years.length - 1].year).toBe(2047);
    expect(a.planned).toMatchObject({ year: 2047, shift: 0 });
  });

  it("says how much more to save when no year is safe", () => {
    const a = answerPlan(lateWorker());
    if (a.state.kind !== "none") throw new Error(`expected none, got ${a.state.kind}`);
    expect(a.state.bestYear).toBe(2030);
    expect(a.state.extraMonthly).toBeGreaterThan(0);
    expect(a.extraMonthlyForPlanned).toBe(a.state.extraMonthly);
  });

  it("reports odds when everyone has retired and nobody has a salary", () => {
    const a = answerPlan(input({ people: [person({ retireAge: 55, salary: 0 })] }));
    expect(a.state.kind).toBe("retired");
  });

  it("finds a later year for the cautious answer", () => {
    const a = answerPlan(volatile());
    if (a.state.kind !== "safe") throw new Error(`expected safe, got ${a.state.kind}`);
    expect(a.cautious!.odds).toBeGreaterThanOrEqual(95);
    expect(a.cautious!.year).toBeGreaterThan(a.state.year);
  });
});

describe("yearStrip", () => {
  it("returns a window around the safe year", () => {
    const strip = yearStrip(answerPlan(longPlan()), 12);
    const a = answerPlan(longPlan());
    if (a.state.kind !== "safe") throw new Error(`expected safe, got ${a.state.kind}`);
    expect(strip).toHaveLength(12);
    expect(strip[6].year).toBe(a.state.year);
  });

  const window = (state: PlanAnswer["state"], planned: PlanAnswer["planned"]): number[] => {
    const years = Array.from({ length: 20 }, (_, i) => ({ year: 2027 + i, shift: i, odds: 50 }));
    const answer = { state, planned, cautious: null, years, extraMonthlyForPlanned: null };
    return yearStrip(answer, 5).map((y) => y.year);
  };

  it("centers on the best year when none is safe", () => {
    const state = { kind: "none", bestYear: 2037, shift: 10, bestOdds: 50, extraMonthly: null } as const;
    expect(window(state, { year: 2029, shift: 2, odds: 50 })).toEqual([2035, 2036, 2037, 2038, 2039]);
  });

  it("centers on the planned year otherwise", () => {
    const state = { kind: "retired", odds: 50 } as const;
    expect(window(state, { year: 2034, shift: 7, odds: 50 })).toEqual([2032, 2033, 2034, 2035, 2036]);
  });

  it("clamps to the start of the range", () => {
    expect(yearStrip(answerPlan(oneWorker()), 12)[0].year).toBe(2027);
  });

  it("returns every year when there are fewer than asked for", () => {
    const a = answerPlan(input({ people: [person({ birthYear: 1957, retireAge: 72 })], planToAge: 95 }));
    expect(yearStrip(a, 12)).toEqual(a.years);
    expect(a.years).toHaveLength(6); // 2027 to 2032
  });
});

describe("extraMonthlyFor", () => {
  it("returns zero when the year is already safe", () => {
    expect(extraMonthlyFor(oneWorker(), 1)).toBe(0);
  });

  it("returns a figure on the $25 grid that is just enough", () => {
    const plan = volatile();
    const extra = extraMonthlyFor(plan, 0)!;
    expect(extra % 25).toBe(0);
    expect(simulateOdds({ ...plan, extraMonthlySavings: extra }, 0)).toBeGreaterThanOrEqual(85);
    expect(simulateOdds({ ...plan, extraMonthlySavings: extra - 25 }, 0)).toBeLessThan(85);
  });
});

describe("extraMonthlyFor with a single pay check", () => {
  it("finds the amount even though saving far more would be worse", () => {
    const plan = onePayCheck();
    const odds = (extra: number) => simulateOdds({ ...plan, extraMonthlySavings: extra }, 0);
    expect(odds(20_000)).toBeLessThan(85);
    const extra = extraMonthlyFor(plan, 0)!;
    expect(extra).toBeGreaterThan(0);
    expect(extra).toBeLessThanOrEqual(250);
    expect(extra % 25).toBe(0);
    expect(odds(extra)).toBeGreaterThanOrEqual(85);
    expect(odds(extra - 25)).toBeLessThan(85);
  });
});

describe("agesIn", () => {
  it("gives each person's age that year", () => {
    const people = [person(), person({ id: "b", name: "Blair", birthYear: 1970 })];
    expect(agesIn(input({ people }), 2030)).toEqual([
      { name: "Alex", age: 63 },
      { name: "Blair", age: 60 },
    ]);
  });
});

describe("assumptionLine", () => {
  const base = () => input({ people: [person({ healthcarePre65: 18000 })], expectedReturn: 7 });

  it("names the assumptions that matter most", () => {
    expect(assumptionLine(base())).toBe(
      "Assumes 7% growth, healthcare before 65 at $18,000 each, and no Social Security cut.",
    );
    expect(assumptionLine({ ...base(), ssCutPercent: 22, ssCutStartYear: 2033 })).toBe(
      "Assumes 7% growth, healthcare before 65 at $18,000 each, and Social Security cut 22% from 2033.",
    );
  });

  it("gives a range when before-65 costs differ", () => {
    const people = [person({ healthcarePre65: 18000 }), person({ id: "b", healthcarePre65: 12000 })];
    expect(assumptionLine({ ...base(), people })).toContain("healthcare before 65 at $12,000 to $18,000 each");
  });

  it("uses the from-65 cost when everyone plans to retire at 65 or later", () => {
    const people = [person({ retireAge: 65, healthcareFrom65: 7500 })];
    expect(assumptionLine({ ...base(), people })).toContain("healthcare at $7,500 each");
  });

  it("describes the year being shown, not the planned one", () => {
    const people = [person({ retireAge: 65, healthcarePre65: 18000, healthcareFrom65: 7500 })];
    const late = { ...base(), planToAge: 90, people };
    expect(assumptionLine(late, -1)).toContain("healthcare before 65 at $18,000 each");
    expect(assumptionLine(late, 0)).toContain("healthcare at $7,500 each");
    const early = { ...late, people: [{ ...people[0], retireAge: 62 }] };
    expect(assumptionLine(early, 2)).toContain("healthcare before 65 at $18,000 each");
    expect(assumptionLine(early, 3)).toContain("healthcare at $7,500 each");
  });

  it("counts only the people who pay before 65", () => {
    // Alex retires at 62 and is covered by Sam's job until 65.
    const alex = person({ healthcarePre65: 18000, healthcareFrom65: 7500 });
    const sam = person({ id: "b", name: "Sam", birthYear: 1970, retireAge: 64, healthcarePre65: 12000, healthcareFrom65: 7500 });
    const couple = { ...base(), planToAge: 90, people: [alex, sam] };
    expect(assumptionLine(couple)).toContain("healthcare before 65 at $12,000 each");
    expect(assumptionLine({ ...couple, partnerCoverage: false })).toContain("at $12,000 to $18,000 each");
  });

  it("uses the from-65 cost when everyone is past 65", () => {
    const people = [person({ birthYear: 1950, healthcareFrom65: 7500 })];
    expect(assumptionLine({ ...base(), people })).toBe(
      "Assumes 7% growth, healthcare at $7,500 each, and no Social Security cut.",
    );
  });
});

describe("stopsBeforeClaiming", () => {
  const early = (over: Parameters<typeof person>[0] = {}) =>
    input({ people: [person({ ssMonthlyAtFra: 2000, ...over })] });

  it("names someone who retires before claiming with no stop-work figure", () => {
    expect(stopsBeforeClaiming(early(), 0)).toEqual(["Alex"]);
  });

  it("skips people who work to full retirement age and claim later", () => {
    expect(stopsBeforeClaiming(early({ retireAge: 68, claimAge: 70 }), 0)).toEqual([]);
  });

  it("skips people whose benefit needs no adjustment", () => {
    expect(stopsBeforeClaiming(early(), 5)).toEqual([]); // retires 2034, the year they claim
    expect(stopsBeforeClaiming(early({ ssMonthlyAtFra: 0 }), 0)).toEqual([]);
    expect(stopsBeforeClaiming(early({ ssStopWorkAge: 62, ssStopWorkMonthly: 1500 }), 0)).toEqual([]);
  });
});

it("shows the best year, not the planned one, when none is safe", () => {
  const state = { kind: "none", bestYear: 2040, shift: 11, bestOdds: 60, extraMonthly: null } as const;
  expect(shownShift({ ...answerPlan(oneWorker()), state })).toBe(11);
});
