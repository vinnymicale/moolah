import { describe, expect, it } from "vitest";
import { earlyAccessGap } from "./early-access";
import type { AccessAccount } from "./early-access";
import { input, person } from "./fixtures";

// Retires at 53 in 2030 and needs 33,000 a year until turning 60 in 2037.
const early = (retireAge = 53) =>
  input({
    startingBalance: 400_000,
    people: [person({ birthYear: 1977, retireAge, ownContributions: [], healthcarePre65: 0 })],
  });

function account(over: Partial<AccessAccount> = {}): AccessAccount {
  return {
    ownerId: "a",
    kind: "K401",
    governmental: false,
    balance: 400_000,
    rothContributions: 0,
    currentEmployer: false,
    ...over,
  };
}

describe("earlyAccessGap", () => {
  it("counts every withdrawal before 60 when it is all in a 401(k)", () => {
    expect(earlyAccessGap(early(), [account()], 0)).toEqual({
      gap: 231_000,
      fromYear: 2030,
      untilYear: 2036,
    });
  });

  it("lets brokerage money cover part of the gap", () => {
    const accounts = [
      account({ balance: 300_000 }),
      account({ kind: "BROKERAGE", balance: 100_000 }),
    ];
    expect(earlyAccessGap(early(), accounts, 0)?.gap).toBe(131_000);
  });

  it("reaches Roth IRA contributions", () => {
    const accounts = [
      account({ balance: 300_000 }),
      account({ kind: "ROTH_IRA", balance: 100_000, rothContributions: 60_000 }),
    ];
    expect(earlyAccessGap(early(), accounts, 0)?.gap).toBe(171_000);
  });

  it("opens a governmental 457(b) at retirement", () => {
    expect(earlyAccessGap(early(), [account({ kind: "K457B", governmental: true })], 0)).toBeNull();
    expect(earlyAccessGap(early(), [account({ kind: "K457B" })], 0)?.gap).toBe(231_000);
  });

  it("opens the current employer's 401(k) when retiring at 55", () => {
    expect(earlyAccessGap(early(55), [account({ currentEmployer: true })], 0)).toBeNull();
    expect(earlyAccessGap(early(55), [account()], 0)?.gap).toBe(165_000);
  });

  it("has nothing to check when retiring at 60", () => {
    expect(earlyAccessGap(early(60), [account()], 0)).toBeNull();
  });

  it("has nothing to check without accounts", () => {
    expect(earlyAccessGap(early(), [], 0)).toBeNull();
  });
});
