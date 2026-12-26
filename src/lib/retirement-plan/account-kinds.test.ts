import { describe, expect, it } from "vitest";
import { defaultIncluded, defaultKind, isWorkplacePlan, limitGroup, needsOwner } from "./account-kinds";

describe("defaultKind", () => {
  it.each([
    ["Roth 401(k)", "K401"],
    ["Vanguard Roth IRA", "ROTH_IRA"],
    ["Rollover IRA", "TRADITIONAL_IRA"],
    ["Fidelity HSA", "HSA"],
    ["TSP", "TSP"],
    ["Work 403(b)", "K403B"],
    ["Old plan", "K401"],
  ] as const)("reads %s as %s", (name, kind) => {
    expect(defaultKind("RETIREMENT", name)).toBe(kind);
  });

  it.each([
    ["Vanguard Roth IRA", "ROTH_IRA"],
    ["Work 401(k)", "K401"],
    ["Company SIMPLE IRA", "SIMPLE_IRA"],
    ["Simple Path Investing", "BROKERAGE"],
    ["Taxable", "BROKERAGE"],
    ["State 457(b)", "K457B"],
    ["457b plan", "K457B"],
    ["Brokerage x4570", "BROKERAGE"],
    ["Brokerage 4570", "BROKERAGE"],
    ["Brokerage 1457", "BROKERAGE"],
  ] as const)("reads the investment account %s as %s", (name, kind) => {
    expect(defaultKind("INVESTMENT", name)).toBe(kind);
  });

  it("goes by type for non-retirement accounts", () => {
    expect(defaultKind("CHECKING", "IRA sweep")).toBe("CASH");
    expect(defaultKind("SAVINGS", "Rainy day")).toBe("CASH");
    expect(defaultKind("PROPERTY", "House")).toBe("OTHER");
  });
});

describe("kind helpers", () => {
  it("groups kinds by the limit they share", () => {
    expect(limitGroup("TSP")).toBe("deferral");
    expect(limitGroup("K457B")).toBe("deferral457");
    expect(limitGroup("ROTH_IRA")).toBe("ira");
    expect(limitGroup("SEP_IRA")).toBe("employer");
    expect(limitGroup("CASH")).toBe("none");
  });

  it("knows which kinds need an owner and which are workplace plans", () => {
    expect(needsOwner("HSA")).toBe(true);
    expect(needsOwner("BROKERAGE")).toBe(false);
    expect(isWorkplacePlan("K401A")).toBe(true);
    expect(isWorkplacePlan("SEP_IRA")).toBe(false);
  });

  it("includes retirement and investment accounts by default", () => {
    expect(defaultIncluded("RETIREMENT")).toBe(true);
    expect(defaultIncluded("INVESTMENT")).toBe(true);
    expect(defaultIncluded("SAVINGS")).toBe(false);
  });
});
