import { describe, expect, it } from "vitest";
import { input, item, person } from "./fixtures";
import { yearlyCashFlows } from "./simulate";
import { survivorCheck } from "./survivor";
import type { SimInput, SimPerson } from "./types";

const sam = (over: Partial<SimPerson> = {}) => person({ id: "sam", name: "Sam", ...over });
const alex = (over: Partial<SimPerson> = {}) => person({ id: "alex", ...over });
const couple = (over: Partial<SimInput> = {}) => input({ people: [sam(), alex()], ...over });

describe("cash flow after a death", () => {
  const after = (year: number, over: Partial<SimInput> = {}) =>
    yearlyCashFlows(couple({ death: { personId: "sam", year }, ...over }), 0);

  it("stops their pay and savings, then spends the survivor's share", () => {
    // 2027 both save. 2028 Alex's pay covers 22,500. From 2029: (22,500 + 1,000 healthcare) x 1.1.
    expect(after(2028).map(Math.round)).toEqual([20_000, 10_000, -25_850, -25_850, -25_850]);
  });

  it("draws on savings when the survivor's pay falls short", () => {
    const people = [sam(), alex({ salary: 20_000, ownContributions: [] })];
    // Take-home is 20,000 less 7.65% and federal tax, against 30,000 of spending.
    const [, short] = after(2028, { people, survivorSpendingPercent: 100 });
    expect(short).toBeLessThan(-(30_000 - 18_470) * 1.1);
    expect(short).toBeGreaterThan(-15_000);
  });

  it("taxes the survivor as single", () => {
    const people = [sam(), alex({ salary: 100_000, ownContributions: [] })];
    const flow = (filingStatus: SimInput["filingStatus"]) =>
      after(2028, { people, annualSpending: 200_000, filingStatus })[1];
    expect(flow("MARRIED_JOINT")).toBeCloseTo(flow("SINGLE"));
  });

  it("ends their own income and costs, and keeps the household's", () => {
    const start = { type: "year" as const, year: 2027 };
    const items = [
      item({ id: "pension", kind: "income", personId: "sam", annualAmount: 7_000, start }),
      item({ id: "care", personId: "sam", annualAmount: 3_000, start }),
      item({ id: "loan", annualAmount: 1_000, start }),
    ];
    expect(after(2029, { items })[2]).toBeCloseTo(-(22_500 + 1_000 + 1_000) * 1.1);
  });

  it("runs until the survivor reaches the plan's last age", () => {
    const people = [sam({ birthYear: 1980 }), alex()];
    expect(after(2028, { people })).toHaveLength(5);
  });
});

describe("survivorCheck", () => {
  it("covers next year, the year they retire and ten years on, for each of them", () => {
    const check = survivorCheck(couple({ planToAge: 90, startingBalance: 5_000_000 }), 0)!;
    expect(check.moments).toEqual([
      { year: 2028, when: "next" },
      { year: 2029, when: "retirement" },
      { year: 2039, when: "later" },
    ]);
    expect(check.rows.map((r) => [r.dies, r.survives])).toEqual([
      ["Sam", "Alex"],
      ["Alex", "Sam"],
    ]);
    expect(check.rows[0].odds).toEqual([100, 100, 100]);
  });

  it("follows the year being shown", () => {
    expect(survivorCheck(couple({ planToAge: 90 }), 3)!.moments.map((m) => m.year)).toEqual([2028, 2032, 2042]);
  });

  it("only looks ahead once they've retired", () => {
    const people = [sam({ retireAge: 55 }), alex({ retireAge: 55 })];
    expect(survivorCheck(couple({ people, planToAge: 90 }), 0)!.moments).toEqual([
      { year: 2028, when: "next" },
      { year: 2037, when: "later" },
    ]);
  });

  it("leaves out a death past the plan's last age, or that nobody is left to see", () => {
    // Sam turns 90 in 2030 and Alex in 2057.
    const people = [sam({ birthYear: 1940, salary: 0 }), alex()];
    const check = survivorCheck(couple({ people, planToAge: 90 }), 0)!;
    expect(check.moments.map((m) => m.year)).toEqual([2028, 2029]);
  });

  it("shows when one of them depends on the other", () => {
    const people = [sam({ ssMonthlyAtFra: 3_000 }), alex({ salary: 0, ownContributions: [] })];
    const check = survivorCheck(couple({ people, planToAge: 90, startingBalance: 200_000 }), 0)!;
    const [samDies, alexDies] = check.rows;
    expect(samDies.odds[0]).toBe(0);
    expect(alexDies.odds[0]).toBe(100);
  });

  it("is only for two people", () => {
    expect(survivorCheck(input({ people: [alex()] }), 0)).toBeNull();
    expect(survivorCheck(couple({ people: [sam(), alex(), alex({ id: "kim" })] }), 0)).toBeNull();
  });
});
