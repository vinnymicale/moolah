import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { accountSettingsSchema, itemSchema, personSchema, planSettingsSchema } from "./inputs";

const person = {
  name: "Sam",
  userId: null,
  birthYear: 1990,
  retireAge: 65,
  salary: 100_000,
  salaryGrowthRate: 1,
  ssMonthlyAtFra: 2_000,
  ssStopWorkAge: null,
  ssStopWorkMonthly: null,
  claimAge: 67,
  healthcarePre65: 18_000,
  healthcareFrom65: 7_500,
  hsaFamily: false,
};
const settings = {
  personId: null,
  included: true,
  kind: "BROKERAGE",
  isRoth: false,
  governmental: true,
  rothContributions: 0,
};
const item = {
  name: "Pension",
  personId: "p1",
  kind: "income",
  annualAmount: 20_000,
  start: { type: "age", age: 65 },
  end: { type: "never" },
  inflationLinked: true,
  affectsSavings: false,
};
const plan = {
  annualSpending: 60_000,
  survivorSpendingPercent: 75,
  taxAllowancePercent: 10,
  healthcareGrowth: 1.5,
  ssCutPercent: 0,
  ssCutStartYear: 2033,
  volatility: 12,
  planToAge: 95,
  expectedReturn: 7,
  inflationRate: 3,
  filingStatus: "SINGLE",
  partnerCoverage: true,
};

type Case = [field: string, schema: z.ZodType, input: (value: unknown) => object, label: RegExp];
const field = (schema: z.ZodType, base: object, key: string, label: RegExp): Case => [
  key,
  schema,
  (value) => ({ ...base, [key]: value }),
  label,
];

const numbers: Case[] = [
  field(personSchema, person, "birthYear", /birth year/i),
  field(personSchema, person, "retireAge", /retirement age/i),
  field(personSchema, person, "salaryGrowthRate", /salary growth/i),
  field(personSchema, person, "claimAge", /claiming age/i),
  field(planSettingsSchema, plan, "taxAllowancePercent", /tax allowance/i),
  field(planSettingsSchema, plan, "survivorSpendingPercent", /spending if one of you dies/i),
  field(planSettingsSchema, plan, "healthcareGrowth", /healthcare growth/i),
  field(planSettingsSchema, plan, "ssCutPercent", /social security cut/i),
  field(planSettingsSchema, plan, "ssCutStartYear", /cut's first year/i),
  field(planSettingsSchema, plan, "volatility", /volatility/i),
  field(planSettingsSchema, plan, "planToAge", /plan-to age/i),
  field(planSettingsSchema, plan, "expectedReturn", /expected return/i),
  field(planSettingsSchema, plan, "inflationRate", /inflation/i),
  ["start age", itemSchema, (age) => ({ ...item, start: { type: "age", age } }), /start age/i],
  ["start year", itemSchema, (year) => ({ ...item, start: { type: "year", year } }), /start year/i],
  ["end year", itemSchema, (year) => ({ ...item, end: { type: "year", year } }), /end year/i],
  ["end count", itemSchema, (count) => ({ ...item, end: { type: "years", count } }), /number of years/i],
];
const amounts: Case[] = [
  field(personSchema, person, "salary", /salary/i),
  field(personSchema, person, "ssMonthlyAtFra", /social security/i),
  field(personSchema, person, "healthcarePre65", /healthcare before 65/i),
  field(personSchema, person, "healthcareFrom65", /healthcare from 65/i),
  field(accountSettingsSchema, settings, "rothContributions", /roth contributions/i),
  field(itemSchema, item, "annualAmount", /amount/i),
  field(planSettingsSchema, plan, "annualSpending", /yearly spending/i),
];
const choices: Case[] = [
  field(personSchema, person, "hsaFamily", /hsa/i),
  field(accountSettingsSchema, settings, "kind", /account/i),
  field(accountSettingsSchema, settings, "included", /included/i),
  field(itemSchema, item, "kind", /income or a cost/i),
  field(itemSchema, item, "start", /starts/i),
  field(itemSchema, item, "end", /ends/i),
  field(planSettingsSchema, plan, "filingStatus", /filing status/i),
  field(planSettingsSchema, plan, "partnerCoverage", /partner/i),
];

function message(schema: z.ZodType, input: object): string {
  const result = schema.safeParse(input);
  expect(result.success).toBe(false);
  return result.error!.issues[0].message;
}

it.each([...numbers, ...amounts, ...choices])("%s: blank or bad values name the field", (_, schema, input, label) => {
  for (const bad of ["", "  ", "abc", null, undefined, [], NaN]) {
    const text = message(schema, input(bad));
    expect(text).not.toMatch(/invalid input/i);
    expect(text).toMatch(label);
  }
});

it("a blank name says so", () => {
  for (const bad of ["", "  ", null, undefined, 5]) expect(message(personSchema, { ...person, name: bad })).toBe("Enter a name.");
});

it.each([
  ["stop-work age", { ssStopWorkAge: "", ssStopWorkMonthly: 900 }, /stop-work age/i],
  ["stop-work benefit", { ssStopWorkAge: 50, ssStopWorkMonthly: "" }, /stop-work benefit/i],
])("a blank %s names the field", (_, change, label) => {
  expect(message(personSchema, { ...person, ...change })).toMatch(label);
});

it.each(numbers)(
  "%s: rejects other values that coerce to a number",
  (_, schema, input) => {
    for (const bad of [true, false, new Date(0), "0x10", "Infinity"]) {
      expect(schema.safeParse(input(bad)).success).toBe(false);
    }
  },
);

it.each(amounts)("%s: stays within what the database can store", (_, schema, input) => {
  expect(message(schema, input(1e12))).toMatch(/less than/i);
  // Two decimals are stored, so this one would round up to the limit.
  expect(schema.safeParse(input(999_999_999_999.999)).success).toBe(false);
  expect(schema.safeParse(input(999_999_999_999.99)).success).toBe(true);
});

describe("amounts that must be above 0", () => {
  it.each(amounts.slice(-2))("%s: is at least a cent", (_, schema, input) => {
    expect(schema.safeParse(input(0.004)).success).toBe(false);
    expect(schema.safeParse(input(0.01)).success).toBe(true);
  });
});

it("accepts numbers typed as text", () => {
  expect(planSettingsSchema.parse({ ...plan, volatility: " 12.5 ", expectedReturn: "-2", annualSpending: "$60,000" })).toMatchObject(
    { volatility: 12.5, expectedReturn: -2, annualSpending: 60_000 },
  );
});
