import { describe, expect, it } from "vitest";
import { answerPlan } from "./answer";
import { input, item, person } from "./fixtures";
import { applyOverrides, describeChanges, overridesSchema, planBasis, pruneOverrides } from "./scenario";

const base = () => input({ people: [person()], items: [item({ id: "car", name: "Car loan" })] });

describe("overridesSchema", () => {
  it("rejects values out of range and unknown keys", () => {
    expect(overridesSchema.safeParse({ people: { a: { claimAge: 61 } } }).success).toBe(false);
    expect(overridesSchema.safeParse({ annualSpending: 0 }).success).toBe(false);
    expect(overridesSchema.safeParse({ nope: 1 }).success).toBe(false);
    expect(overridesSchema.safeParse({ people: { a: { nope: 1 } } }).success).toBe(false);
    expect(overridesSchema.safeParse({ expectedReturn: -21 }).success).toBe(false);
    expect(overridesSchema.safeParse({ expectedReturn: 31 }).success).toBe(false);
  });

  it("accepts a full scenario", () => {
    const o = {
      people: { a: { retireAge: 60, claimAge: 70, healthcarePre65: 0 } },
      items: { car: false },
      extraMonthlySavings: -200,
      stopContributing: true,
      annualSpending: 40_000,
      expectedReturn: 6,
      ssCutPercent: 22,
      ssCutStartYear: 2033,
    };
    expect(overridesSchema.parse(o)).toEqual(o);
  });
});

describe("applyOverrides", () => {
  it("returns an equal input for no overrides", () => {
    expect(applyOverrides(base(), {})).toEqual(base());
  });

  it("applies every field without touching the original", () => {
    const original = base();
    const changed = applyOverrides(original, {
      people: { a: { retireAge: 65, claimAge: 70, healthcarePre65: 2_000 } },
      items: { car: false },
      extraMonthlySavings: 100,
      stopContributing: true,
      annualSpending: 40_000,
      expectedReturn: 6,
      ssCutPercent: 22,
      ssCutStartYear: 2035,
    });
    expect(changed.people[0]).toMatchObject({
      retireAge: 65,
      claimAge: 70,
      healthcarePre65: 2_000,
    });
    expect(changed.items[0].enabled).toBe(false);
    expect(changed).toMatchObject({
      extraMonthlySavings: 100,
      stopContributing: true,
      annualSpending: 40_000,
      expectedReturn: 6,
      ssCutPercent: 22,
      ssCutStartYear: 2035,
    });
    expect(original).toEqual(base());
  });

  it("ignores people and items that no longer exist", () => {
    const o = { people: { gone: { retireAge: 50 } }, items: { old: false } };
    const changed = applyOverrides(base(), o);
    expect(changed).toEqual(base());
    expect(() => answerPlan(changed)).not.toThrow();
    expect(pruneOverrides(base(), o)).toEqual({});
  });
});

describe("pruneOverrides", () => {
  it("drops values equal to the plan and keeps the rest", () => {
    const o = {
      people: { a: { retireAge: 62, claimAge: 70 } },
      items: { car: true },
      annualSpending: 30_000,
      expectedReturn: 5,
      stopContributing: false,
    };
    expect(pruneOverrides(base(), o)).toEqual({
      people: { a: { claimAge: 70 } },
      expectedReturn: 5,
    });
  });
});

describe("pruneOverrides, for values that can't apply", () => {
  it("drops the cut's year when neither side has a cut", () => {
    const plan = input({ ssCutPercent: 0 });
    expect(pruneOverrides(plan, { ssCutStartYear: 2040 })).toEqual({});
    expect(pruneOverrides(plan, { ssCutPercent: 0, ssCutStartYear: 2040 })).toEqual({});
    expect(pruneOverrides(plan, { ssCutPercent: 10, ssCutStartYear: 2040 })).toEqual({ ssCutPercent: 10, ssCutStartYear: 2040 });
    const cut = input({ ssCutPercent: 22 });
    expect(pruneOverrides(cut, { ssCutStartYear: 2040 })).toEqual({ ssCutStartYear: 2040 });
    expect(pruneOverrides(cut, { ssCutPercent: 0, ssCutStartYear: 2040 })).toEqual({ ssCutPercent: 0 });
  });

  it("drops a claiming age that has passed since the scenario was saved", () => {
    const plan = input({ people: [person({ birthYear: 1960, claimAge: 70 })] });
    expect(pruneOverrides(plan, { people: { a: { claimAge: 66 } } })).toEqual({});
    expect(pruneOverrides(plan, { people: { a: { claimAge: 67 } } })).toEqual({ people: { a: { claimAge: 67 } } });
  });
});

describe("describeChanges", () => {
  it("formats spending", () => {
    expect(describeChanges(base(), { annualSpending: 40_000 })).toEqual([
      { label: "Yearly spending", from: "$30,000", to: "$40,000" },
    ]);
  });

  it("describes a Social Security cut as one change", () => {
    expect(describeChanges(base(), { ssCutPercent: 22, ssCutStartYear: 2033 })).toEqual([
      { label: "Social Security cut", from: "Off", to: "22% from 2033" },
    ]);
    expect(describeChanges(base(), { ssCutStartYear: 2040 })).toEqual([]);
  });

  it("names an item that is left out", () => {
    expect(describeChanges(base(), { items: { car: false } })).toEqual([
      { label: "Car loan", from: "Included", to: "Left out" },
    ]);
  });

  it("names the person for their own settings", () => {
    expect(describeChanges(base(), { people: { a: { retireAge: 65 } } })).toEqual([
      { label: "Alex retirement age", from: "62", to: "65" },
    ]);
  });

  it("shows cents only when whole dollars would look the same", () => {
    const plan = input({ annualSpending: 40_000.25, people: [person({ healthcarePre65: 1_000 })] });
    expect(describeChanges(plan, { annualSpending: 40_000, people: { a: { healthcarePre65: 1_000.4 } } })).toEqual([
      { label: "Alex healthcare before 65", from: "$1,000.00", to: "$1,000.40" },
      { label: "Yearly spending", from: "$40,000.25", to: "$40,000.00" },
    ]);
    expect(describeChanges(plan, { annualSpending: 45_000 })).toEqual([
      { label: "Yearly spending", from: "$40,000", to: "$45,000" },
    ]);
  });

  it("lists nothing for values equal to the plan", () => {
    expect(describeChanges(base(), { annualSpending: 30_000 })).toEqual([]);
  });
});

describe("planBasis", () => {
  const boat = item({ id: "boat", name: "Boat" });
  const plan = input({ people: [person(), person({ id: "b", name: "Sam" })], items: [boat, item({ id: "rent" })] });

  it("holds the plan's side of each change, and the whole of a removed item", () => {
    expect(planBasis(plan, { annualSpending: 1, people: { a: { retireAge: 60 } }, items: { boat: false } })).toEqual({
      people: { a: { name: "Alex", retireAge: 62 } },
      items: { boat },
      settings: { annualSpending: 30_000 },
    });
  });

  it("takes both cut fields when either one changes", () => {
    const both = { people: {}, items: {}, settings: { ssCutPercent: 0, ssCutStartYear: 2033 } };
    expect(planBasis(plan, { ssCutPercent: 22 })).toEqual(both);
    expect(planBasis(plan, { ssCutStartYear: 2040 })).toEqual(both);
  });

  it("leaves out what applying ignores", () => {
    expect(planBasis(plan, { extraMonthlySavings: 500, stopContributing: true, items: { rent: true } })).toEqual({
      people: {},
      items: {},
      settings: {},
    });
  });
});
