// String values equal the Prisma enum of the same name.
export const ACCOUNT_KINDS = [
  "K401",
  "K403B",
  "K457B",
  "TSP",
  "K401A",
  "SEP_IRA",
  "SIMPLE_IRA",
  "TRADITIONAL_IRA",
  "ROTH_IRA",
  "HSA",
  "BROKERAGE",
  "CASH",
  "OTHER",
] as const;

export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const KIND_LABELS: Record<AccountKind, string> = {
  K401: "401(k)",
  K403B: "403(b)",
  K457B: "457(b)",
  TSP: "TSP",
  K401A: "401(a)",
  SEP_IRA: "SEP IRA",
  SIMPLE_IRA: "SIMPLE IRA",
  TRADITIONAL_IRA: "Traditional IRA",
  ROTH_IRA: "Roth IRA",
  HSA: "HSA",
  BROKERAGE: "Brokerage",
  CASH: "Cash",
  OTHER: "Other",
};

/** Which annual IRS limit a kind draws on. */
export type LimitGroup = "deferral" | "deferral457" | "simple" | "ira" | "hsa" | "employer" | "none";

const GROUPS: Record<AccountKind, LimitGroup> = {
  K401: "deferral",
  K403B: "deferral",
  K457B: "deferral457",
  TSP: "deferral",
  K401A: "employer",
  SEP_IRA: "employer",
  SIMPLE_IRA: "simple",
  TRADITIONAL_IRA: "ira",
  ROTH_IRA: "ira",
  HSA: "hsa",
  BROKERAGE: "none",
  CASH: "none",
  OTHER: "none",
};

export function limitGroup(kind: AccountKind): LimitGroup {
  return GROUPS[kind];
}

export function needsOwner(kind: AccountKind): boolean {
  return limitGroup(kind) !== "none";
}

export function isWorkplacePlan(kind: AccountKind): boolean {
  return ["K401", "K403B", "K457B", "TSP", "K401A"].includes(kind);
}

// First match wins, so "Roth 401(k)" is a 401(k) and "SIMPLE IRA" is not a plain IRA.
const NAME_PATTERNS: [RegExp, AccountKind][] = [
  [/401\s*\(?\s*a\b/i, "K401A"],
  [/403\s*\(?\s*b\b/i, "K403B"],
  [/\b457(?!\d)/, "K457B"],
  [/\btsp\b|thrift/i, "TSP"],
  [/401\s*\(?\s*k\b/i, "K401"],
  [/\bhsa\b|health savings/i, "HSA"],
  [/\bsep\b/i, "SEP_IRA"],
  [/\bsimple\b/i, "SIMPLE_IRA"],
  [/roth/i, "ROTH_IRA"],
  [/\bira\b/i, "TRADITIONAL_IRA"],
];

/** Best guess from an account's type and name, for accounts nobody has classified. */
export function defaultKind(type: string, name: string): AccountKind {
  if (type === "CHECKING" || type === "SAVINGS" || type === "CASH") return "CASH";
  if (type !== "RETIREMENT" && type !== "INVESTMENT") return "OTHER";
  const kind = NAME_PATTERNS.find(([pattern]) => pattern.test(name))?.[1];
  if (type === "RETIREMENT") return kind ?? "K401";
  // An ordinary brokerage can have "simple" in its name without being a SIMPLE IRA.
  if (kind === "SIMPLE_IRA" && !/\bsimple\s+ira\b/i.test(name)) return "BROKERAGE";
  return kind ?? "BROKERAGE";
}

/** Whether a workplace plan holds Roth money, judging by its name. */
export function defaultIsRoth(kind: AccountKind, name: string): boolean {
  return isWorkplacePlan(kind) && /roth/i.test(name);
}

export function defaultIncluded(type: string): boolean {
  return type === "RETIREMENT" || type === "INVESTMENT";
}
