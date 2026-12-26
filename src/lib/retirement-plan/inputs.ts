// What the retirement forms submit. Kept out of the actions file because a
// "use server" module can only export async functions.

import { z } from "zod";
import { normalizeMoneyString } from "@/lib/money";
import { ACCOUNT_KINDS } from "./account-kinds";
import type { ItemEnd, ItemStart } from "./types";

// The most a DECIMAL(14,2) column holds.
const MAX_MONEY = 999_999_999_999.99;

// Not z.coerce: it turns a cleared field into 0, which would save as a real answer.
function numeric(error: string) {
  return z.union(
    [
      z.number(),
      z
        .string()
        .trim()
        .regex(/^[+-]?(\d+\.?\d*|\.\d+)$/, error)
        .transform(Number),
    ],
    { error },
  );
}

function numberBetween(label: string, min: number, max: number) {
  const error = `${label} must be a number from ${min} to ${max}.`;
  return numeric(error).pipe(z.number().min(min, error).max(max, error));
}

function wholeBetween(label: string, min: number, max: number) {
  const error = `${label} must be a whole number from ${min} to ${max}.`;
  return numeric(error).pipe(z.number().int(error).min(min, error).max(max, error));
}

function amount(label: string, min: number, tooSmall: string) {
  const error = `${label} must be an amount, like 1,200.`;
  return z
    .union([z.number(), z.string()], { error })
    .transform((value, ctx) => {
      const parsed = typeof value === "number" ? value : normalizeMoneyString(value);
      if (parsed !== null) return parsed;
      ctx.addIssue({ code: "custom", message: error });
      return z.NEVER;
    })
    .pipe(z.number().min(min, tooSmall).max(MAX_MONEY, `${label} must be less than 1 trillion.`));
}

const money = (label: string) => amount(label, 0, `${label} can't be negative.`);
// Anything under a cent would be stored as 0.
const moneyAboveZero = (label: string) => amount(label, 0.01, `${label} must be at least 0.01.`);

const yesNo = (error: string) => z.boolean({ error });
const optionalId = (error: string) => z.string({ error }).min(1, error).nullable();

const nameSchema = z
  .string({ error: "Enter a name." })
  .trim()
  .min(1, "Enter a name.")
  .max(60, "Names can be up to 60 characters.");

// Checks that need today's date or a person's birth year are in the actions,
// which know the user's timezone.

export const personSchema = z
  .object({
    name: nameSchema,
    /** The login this person uses, if they have one. It only adds a "You" label. */
    userId: optionalId("Choose a login, or none."),
    birthYear: numeric("Enter a birth year.").pipe(
      z.number().int("Enter a birth year.").min(1900, "Birth year must be 1900 or later."),
    ),
    retireAge: wholeBetween("Retirement age", 30, 100),
    salary: money("Salary"),
    salaryGrowthRate: numberBetween("Salary growth", -10, 20),
    ssMonthlyAtFra: money("Social Security"),
    ssStopWorkAge: wholeBetween("The stop-work age", 30, 70).nullable(),
    ssStopWorkMonthly: money("The stop-work benefit").nullable(),
    claimAge: wholeBetween("Claiming age", 62, 70),
    healthcarePre65: money("Healthcare before 65"),
    healthcareFrom65: money("Healthcare from 65"),
    hsaFamily: yesNo("Choose whether their HSA covers a family."),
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
  personId: optionalId("Choose an owner, or joint."),
  included: yesNo("Choose whether this account is included."),
  kind: z.enum(ACCOUNT_KINDS, { error: "Choose a kind of account." }),
  isRoth: yesNo("Choose whether this account is Roth."),
  governmental: yesNo("Choose whether this is a governmental plan."),
  rothContributions: money("Roth contributions"),
});

const year = (label: string) => wholeBetween(label, 1900, 2200);

const itemStartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("year"), year: year("The start year") }),
  z.object({ type: z.literal("age"), age: wholeBetween("The start age", 0, 120) }),
  z.object({ type: z.literal("retirement") }),
], { error: "Choose when this starts." }) satisfies z.ZodType<ItemStart>;

const itemEndSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("year"), year: year("The end year") }),
  z.object({ type: z.literal("years"), count: wholeBetween("Number of years", 1, 100) }),
  z.object({ type: z.literal("never") }),
], { error: "Choose when this ends." }) satisfies z.ZodType<ItemEnd>;

export const itemSchema = z
  .object({
    name: nameSchema,
    personId: optionalId("Choose a person, or the household."),
    kind: z.enum(["income", "cost"], { error: "Choose whether this is income or a cost." }),
    annualAmount: moneyAboveZero("Amount"),
    start: itemStartSchema,
    end: itemEndSchema,
    inflationLinked: yesNo("Choose whether this keeps up with inflation."),
    affectsSavings: yesNo("Choose whether this affects savings now."),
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
  ssCutStartYear: wholeBetween("The cut's first year", 1900, 2100),
  volatility: numberBetween("Volatility", 0, 40),
  planToAge: wholeBetween("The plan-to age", 70, 110),
  expectedReturn: numberBetween("Expected return", -20, 30),
  inflationRate: numberBetween("Inflation", 0, 20),
  filingStatus: z.enum(["SINGLE", "MARRIED_JOINT", "MARRIED_SEPARATE", "HEAD_OF_HOUSEHOLD"], {
    error: "Choose a filing status.",
  }),
  partnerCoverage: yesNo("Choose whether a working partner covers healthcare."),
});

export type PersonInput = z.input<typeof personSchema>;
export type AccountSettingsInput = z.input<typeof accountSettingsSchema>;
export type ItemInput = z.input<typeof itemSchema>;
export type PlanSettingsInput = z.input<typeof planSettingsSchema>;
