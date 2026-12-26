import { describe, expect, it } from "vitest";
import type { PlanAccountDTO } from "@/lib/queries/retirement-plan";
import { setupSchema } from "@/lib/retirement-plan/inputs";
import {
  JOINT,
  newAccount,
  newPerson,
  ownerOf,
  sourceOf,
  stepProblem,
  toSetupInput,
  UNCHOSEN,
  type AccountDraft,
  type SetupDraft,
} from "./setup-draft";

const TODAY = "2026-12-25";

const sam = newPerson("0", { name: "Sam", userId: "u1", birthYear: "1990", salary: "100,000", ssMonthlyAtFra: "2,000" });
const alex = newPerson("1", { name: "Alex", birthYear: "1992", salary: "0", ssMonthlyAtFra: "0" });

const account = (over: Partial<AccountDraft> = {}, dto: Partial<PlanAccountDTO> = {}): AccountDraft => ({
  ...newAccount(
    {
      id: "a1",
      name: "Work plan",
      type: "RETIREMENT",
      balance: 5_000,
      color: "#000",
      included: true,
      kind: "K401",
      isRoth: false,
      governmental: true,
      rothContributions: 0,
      ownerId: null,
      needsOwner: true,
      hasActiveSchedule: false,
      ...dto,
    },
    false,
  ),
  ...over,
});

const draft = (over: Partial<SetupDraft> = {}): SetupDraft => ({
  people: [sam],
  accounts: [account()],
  annualSpending: "60,000",
  taxAllowancePercent: "10",
  filingStatus: null,
  savedSettings: null,
  ...over,
});

describe("owners", () => {
  it("default to the only person", () => {
    expect(ownerOf(account(), [sam])).toBe("0");
    expect(ownerOf(account({ kind: "BROKERAGE" }), [sam])).toBe("0");
  });

  it("are asked for with several people, unless the account can be joint", () => {
    expect(ownerOf(account(), [sam, alex])).toBe(UNCHOSEN);
    expect(ownerOf(account({ kind: "BROKERAGE" }), [sam, alex])).toBe(JOINT);
    expect(stepProblem("Accounts", draft({ people: [sam, alex] }), TODAY)).toBe("Choose who owns Work plan.");
  });

  it("are asked for again when the person is removed or the kind can't be joint", () => {
    const third = newPerson("2");
    expect(ownerOf(account({ owner: "1" }), [sam, third])).toBe(UNCHOSEN);
    expect(ownerOf(account({ owner: JOINT }), [sam, alex])).toBe(UNCHOSEN);
  });
});

it("takes the contribution type from the kind until one is chosen", () => {
  expect(sourceOf(account())).toBe("EMPLOYEE_PRETAX");
  expect(sourceOf(account({ kind: "ROTH_IRA" }))).toBe("EMPLOYEE_ROTH");
  expect(sourceOf(account({ isRoth: true }))).toBe("EMPLOYEE_ROTH");
  expect(sourceOf(account({ kind: "BROKERAGE" }))).toBe("AFTER_TAX");
  expect(sourceOf(account({ source: "AFTER_TAX" }))).toBe("AFTER_TAX");
});

describe("what gets saved", () => {
  it("is accepted, with owners as positions in the list", () => {
    const accounts = [
      account({ owner: "1", contributes: true, basis: "PERCENT_OF_SALARY", size: "6", matched: true }),
      account({ id: "a2", kind: "BROKERAGE" }),
    ];
    const input = toSetupInput(draft({ people: [sam, alex], accounts }), TODAY);
    expect(setupSchema.safeParse(input).success).toBe(true);
    expect(input.accounts.map((a) => a.owner)).toEqual([1, null]);
    expect(input.schedules).toMatchObject([{ financialAccountId: "a1", percentOfSalary: "6", amount: null }]);
    expect(input.matches).toHaveLength(1);
    expect(input.settings.filingStatus).toBe("MARRIED_JOINT");
  });

  it("leaves out contributions to accounts that aren't counted or already have one", () => {
    const filled = { contributes: true, size: "100", matched: true };
    const accounts = [
      account({ ...filled, included: false }),
      account({ ...filled, id: "a2", hasSchedule: true, hasMatch: true }),
      account({ id: "a3", included: false }, { included: false }),
    ];
    const input = toSetupInput(draft({ accounts }), TODAY);
    expect(input.schedules).toEqual([]);
    expect(input.matches).toEqual([]);
    expect(input.accounts.map((a) => [a.financialAccountId, a.included])).toEqual([["a1", false], ["a2", true]]);
  });
});

it("drops a bad Roth amount once its account is left out", () => {
  const roth = account({ kind: "ROTH_IRA", rothContributions: "abc", included: false });
  const input = toSetupInput(draft({ accounts: [roth] }), TODAY);
  expect(input.accounts).toMatchObject([{ included: false, rothContributions: 0 }]);
  expect(setupSchema.safeParse(input).success).toBe(true);
});

describe("stepping forward", () => {
  it("checks birth years against today on the People step", () => {
    const born = (birthYear: string) => stepProblem("People", draft({ people: [{ ...sam, birthYear }] }), TODAY);
    expect(born("2027")).toBe("Birth year can't be in the future.");
    expect(born("1931")).toBe("The plan-to age must be above the youngest person's age, 95.");
    expect(born("1932")).toBeNull();
  });

  it("names the person or account with the problem", () => {
    const people = [sam, { ...alex, birthYear: "" }];
    expect(stepProblem("People", draft({ people }), TODAY)).toBe("Alex: Enter a birth year.");
    const blank = account({ contributes: true, basis: "PERCENT_OF_SALARY" });
    expect(stepProblem("Contributions", draft({ accounts: [blank] }), TODAY)).toBe(
      "Work plan: Percent must be greater than zero",
    );
    expect(stepProblem("Spending", draft({ annualSpending: "" }), TODAY)).toBe(
      "Yearly spending must be an amount, like 1,200.",
    );
  });

  it("won't take a percent of salary for a joint account", () => {
    const joint = account({ kind: "BROKERAGE", contributes: true, basis: "PERCENT_OF_SALARY", size: "5" });
    expect(stepProblem("Contributions", draft({ people: [sam, alex], accounts: [joint] }), TODAY)).toMatch(/joint/);
  });

  it("lets a complete draft through every step", () => {
    for (const step of ["People", "Accounts", "Contributions", "Spending", "Review"] as const) {
      expect(stepProblem(step, draft(), TODAY)).toBeNull();
    }
  });
});
