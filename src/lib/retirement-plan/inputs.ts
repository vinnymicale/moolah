// What the retirement forms submit. Kept out of the actions file because a
// "use server" module can only export async functions.

import { z } from "zod";
import { moneyInput } from "@/lib/money";
import { ACCOUNT_KINDS } from "./account-kinds";
import type { ItemEnd, ItemStart } from "./types";

const thisYear = () => new Date().getUTCFullYear();

function numberBetween(label: string, min: number, max: number) {
  const error = `${label} must be from ${min} to ${max}.`;
  return z.coerce.number<number | string>({ error }).min(min, error).max(max, error);
}

function wholeBetween(label: string, min: number, max: number) {
  return numberBetween(label, min, max).int(`${label} must be a whole number.`);
}

const money = (label: string) => moneyInput.pipe(z.number().min(0, `${label} can't be negative.`));
const moneyAboveZero = (label: string) =>
  moneyInput.pipe(z.number().positive(`${label} must be greater than zero.`));

const nameSchema = z
  .string()
  .trim()
  .min(1, "Enter a name.")
  .max(60, "Names can be up to 60 characters.");

export const personSchema = z
  .object({
    name: nameSchema,
    /** The login this person uses, if they have one. It only adds a "You" label. */
    userId: z.string().min(1).nullable(),
    // Checked when parsing, so a server left running over New Year stays right.
    birthYear: z.coerce
      .number<number | string>({ error: "Enter a birth year." })
      .int("Enter a birth year.")
      .min(1900, "Birth year must be 1900 or later.")
      .refine((year) => year <= thisYear(), "Birth year can't be in the future."),
    retireAge: wholeBetween("Retirement age", 30, 100),
    salary: money("Salary"),
    salaryGrowthRate: numberBetween("Salary growth", -10, 20),
    ssMonthlyAtFra: money("Social Security"),
    ssStopWorkAge: wholeBetween("The stop-work age", 30, 70).nullable(),
    ssStopWorkMonthly: money("The stop-work benefit").nullable(),
    claimAge: wholeBetween("Claiming age", 62, 70),
    healthcarePre65: money("Healthcare before 65"),
    healthcareFrom65: money("Healthcare from 65"),
    hsaFamily: z.boolean(),
  })
  .refine((p) => (p.ssStopWorkAge === null) === (p.ssStopWorkMonthly === null), {
    message: "Enter both the stop-work age and its monthly benefit, or neither.",
    path: ["ssStopWorkMonthly"],
  })
  .refine((p) => p.ssStopWorkMonthly === null || p.ssStopWorkMonthly <= p.ssMonthlyAtFra, {
    message: "The stop-work benefit can't be higher than the full benefit.",
    path: ["ssStopWorkMonthly"],
  });

export const accountSettingsSchema = z.object({
  /** Null means joint. */
  personId: z.string().min(1).nullable(),
  included: z.boolean(),
  kind: z.enum(ACCOUNT_KINDS),
  isRoth: z.boolean(),
  governmental: z.boolean(),
  rothContributions: money("Roth contributions"),
});

const year = wholeBetween("Year", 1900, 2200);

const itemStartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("year"), year }),
  z.object({ type: z.literal("age"), age: wholeBetween("Age", 0, 120) }),
  z.object({ type: z.literal("retirement") }),
]) satisfies z.ZodType<ItemStart>;

const itemEndSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("year"), year }),
  z.object({ type: z.literal("years"), count: wholeBetween("Number of years", 1, 100) }),
  z.object({ type: z.literal("never") }),
]) satisfies z.ZodType<ItemEnd>;

export const itemSchema = z
  .object({
    name: nameSchema,
    personId: z.string().min(1).nullable(),
    kind: z.enum(["income", "cost"]),
    annualAmount: moneyAboveZero("Amount"),
    start: itemStartSchema,
    end: itemEndSchema,
    inflationLinked: z.boolean(),
    affectsSavings: z.boolean(),
  })
  .refine((i) => i.start.type === "year" || i.personId !== null, {
    message: "Choose whose age or retirement this starts at.",
    path: ["personId"],
  })
  .refine((i) => i.start.type !== "year" || i.end.type !== "year" || i.end.year >= i.start.year, {
    message: "The end year can't be before the start year.",
    path: ["end"],
  });

export const planSettingsSchema = z.object({
  annualSpending: moneyAboveZero("Yearly spending"),
  taxAllowancePercent: numberBetween("Tax allowance", 0, 50),
  healthcareGrowth: numberBetween("Healthcare growth", 0, 10),
  ssCutPercent: numberBetween("The Social Security cut", 0, 100),
  ssCutStartYear: wholeBetween("The cut's first year", 1900, 2100).refine(
    (y) => y >= thisYear(),
    "The cut can't start before this year.",
  ),
  volatility: numberBetween("Volatility", 0, 40),
  planToAge: wholeBetween("The plan-to age", 70, 110),
  expectedReturn: numberBetween("Expected return", -20, 30),
  inflationRate: numberBetween("Inflation", 0, 20),
  filingStatus: z.enum(["SINGLE", "MARRIED_JOINT", "MARRIED_SEPARATE", "HEAD_OF_HOUSEHOLD"]),
  partnerCoverage: z.boolean(),
});

export type PersonInput = z.input<typeof personSchema>;
export type AccountSettingsInput = z.input<typeof accountSettingsSchema>;
export type ItemInput = z.input<typeof itemSchema>;
export type PlanSettingsInput = z.input<typeof planSettingsSchema>;
