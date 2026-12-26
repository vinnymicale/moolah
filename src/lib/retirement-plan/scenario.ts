// A scenario holds only what differs from the plan, so later edits to the plan flow through.

import { z } from "zod";
import { formatUSD, formatUSDWhole } from "@/lib/money";
import type { SimInput, SimItem, SimPerson } from "./types";

const personSchema = z.strictObject({
  retireAge: z.number().int().min(30).max(100).optional(),
  claimAge: z.number().int().min(62).max(70).optional(),
  healthcarePre65: z.number().min(0).optional(),
});

const scenarioShape = z.strictObject({
  people: z.record(z.string(), personSchema).optional(),
  items: z.record(z.string(), z.boolean()).optional(), // enabled or not
  extraMonthlySavings: z.number().optional(),
  stopContributing: z.boolean().optional(),
  annualSpending: z.number().positive().optional(),
  expectedReturn: z.number().min(-20).max(30).optional(),
  ssCutPercent: z.number().min(0).max(100).optional(),
  ssCutStartYear: z.number().int().optional(),
});

export type ScenarioOverrides = z.infer<typeof scenarioShape>;
export const overridesSchema: z.ZodType<ScenarioOverrides> = scenarioShape;

type PersonOverride = z.infer<typeof personSchema>;

const PERSON_FIELDS = [
  { key: "retireAge", label: "retirement age", format: String, exact: String },
  { key: "claimAge", label: "Social Security claiming age", format: String, exact: String },
  { key: "healthcarePre65", label: "healthcare before 65", format: formatUSDWhole, exact: formatUSD },
] as const;

const PLAN_FIELDS = [
  "extraMonthlySavings",
  "stopContributing",
  "annualSpending",
  "expectedReturn",
  "ssCutPercent",
  "ssCutStartYear",
] as const;

export function applyOverrides(input: SimInput, o: ScenarioOverrides): SimInput {
  const people = input.people.map((person): SimPerson => {
    const own = o.people?.[person.id];
    return {
      ...person,
      retireAge: own?.retireAge ?? person.retireAge,
      claimAge: own?.claimAge ?? person.claimAge,
      healthcarePre65: own?.healthcarePre65 ?? person.healthcarePre65,
    };
  });
  const planFields = PLAN_FIELDS.flatMap((key) => (o[key] === undefined ? [] : [[key, o[key]]]));
  return {
    ...input,
    ...Object.fromEntries(planFields),
    people,
    items: input.items.map((item) => ({ ...item, enabled: o.items?.[item.id] ?? item.enabled })),
  };
}

/**
 * Drops anything matching the plan, pointing at people and items it no longer has,
 * or with no effect: a claiming age already passed, or a first year for a cut that ends up off.
 */
export function pruneOverrides(input: SimInput, o: ScenarioOverrides): ScenarioOverrides {
  const people: Record<string, PersonOverride> = {};
  for (const person of input.people) {
    const age = input.startYear - person.birthYear;
    const changed = PERSON_FIELDS.flatMap(({ key }) => {
      const value = o.people?.[person.id]?.[key];
      const passed = key === "claimAge" && value !== undefined && value < age;
      return value === undefined || value === person[key] || passed ? [] : [[key, value]];
    });
    if (changed.length > 0) people[person.id] = Object.fromEntries(changed);
  }

  const items: Record<string, boolean> = {};
  for (const item of input.items) {
    const enabled = o.items?.[item.id];
    if (enabled !== undefined && enabled !== item.enabled) items[item.id] = enabled;
  }

  const noCut = (o.ssCutPercent ?? input.ssCutPercent) === 0;
  const rest = PLAN_FIELDS.flatMap((key) =>
    o[key] === undefined || o[key] === input[key] || (key === "ssCutStartYear" && noCut) ? [] : [[key, o[key]]],
  );

  return {
    ...(Object.keys(people).length > 0 && { people }),
    ...(Object.keys(items).length > 0 && { items }),
    ...Object.fromEntries(rest),
  };
}

type PlanValues = Pick<SimInput, "annualSpending" | "expectedReturn" | "ssCutPercent" | "ssCutStartYear"> & {
  people: Pick<SimPerson, "id" | "name" | (typeof PERSON_FIELDS)[number]["key"]>[];
  items: SimItem[];
};

/** What the plan said when someone was asked to confirm changes to it. */
export interface PlanBasis {
  people: Record<string, { name: string } & PersonOverride>;
  /** Items the changes would remove, in full. */
  items: Record<string, SimItem>;
  settings: Partial<Pick<SimInput, "annualSpending" | "expectedReturn" | "ssCutPercent" | "ssCutStartYear">>;
}

/**
 * The plan's side of everything applying `o` would write. The page sends it and the
 * server works it out again, so a change made in between is noticed.
 */
export function planBasis(plan: PlanValues, o: ScenarioOverrides): PlanBasis {
  const people = plan.people.flatMap((person) => {
    const own = o.people?.[person.id];
    if (!own) return [];
    const touched = PERSON_FIELDS.flatMap(({ key }) => (own[key] === undefined ? [] : [[key, person[key]]]));
    return [[person.id, { name: person.name, ...Object.fromEntries(touched) }] as const];
  });
  const { annualSpending, expectedReturn, ssCutPercent, ssCutStartYear } = plan;
  return {
    people: Object.fromEntries(people),
    items: Object.fromEntries(plan.items.flatMap((item) => (o.items?.[item.id] === false ? [[item.id, item]] : []))),
    settings: {
      ...(o.annualSpending !== undefined && { annualSpending }),
      ...(o.expectedReturn !== undefined && { expectedReturn }),
      // Neither means much alone: a new percentage starts from whichever year is saved.
      ...((o.ssCutPercent !== undefined || o.ssCutStartYear !== undefined) && { ssCutPercent, ssCutStartYear }),
    },
  };
}

const included = (enabled: boolean) => (enabled ? "Included" : "Left out");
const percent = (value: number) => `${value}%`;
const socialSecurityCut = (i: SimInput) =>
  i.ssCutPercent === 0 ? "Off" : `${i.ssCutPercent}% from ${i.ssCutStartYear}`;

export function describeChanges(
  input: SimInput,
  o: ScenarioOverrides,
): { label: string; from: string; to: string }[] {
  const changes = pruneOverrides(input, o);
  const after = applyOverrides(input, changes);
  const rows: { label: string; from: string; to: string }[] = [];
  /** `exact` is for amounts that differ but read the same in whole dollars. */
  const add = (label: string, format: (i: SimInput) => string, exact = format) => {
    const shown = format(input) === format(after) ? exact : format;
    const from = shown(input);
    const to = shown(after);
    if (from !== to) rows.push({ label, from, to });
  };

  input.people.forEach((person, index) => {
    for (const { key, label, format, exact } of PERSON_FIELDS) {
      const value = (i: SimInput) => i.people[index][key];
      add(`${person.name} ${label}`, (i) => format(value(i)), (i) => exact(value(i)));
    }
  });
  add("Yearly spending", (i) => formatUSDWhole(i.annualSpending), (i) => formatUSD(i.annualSpending));
  add("Extra saved per month", (i) => formatUSDWhole(i.extraMonthlySavings), (i) => formatUSD(i.extraMonthlySavings));
  add("Stop contributing today", (i) => (i.stopContributing ? "Yes" : "No"));
  add("Expected return", (i) => percent(i.expectedReturn));
  add("Social Security cut", socialSecurityCut);
  input.items.forEach((item, index) => add(item.name, (i) => included(i.items[index].enabled)));
  return rows;
}
