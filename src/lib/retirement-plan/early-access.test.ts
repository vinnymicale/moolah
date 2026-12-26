import { describe, expect, it } from "vitest";
import { earlyAccessGap } from "./early-access";
import type { AccessAccount } from "./early-access";
import { input, item, person } from "./fixtures";
import { yearlyCashFlows } from "./simulate";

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

  it("lets a windfall offset the years after it", () => {
    const windfall = item({
      kind: "income",
      annualAmount: 300_000,
      start: { type: "year", year: 2030 },
      end: { type: "years", count: 1 },
    });
    expect(earlyAccessGap({ ...early(), items: [windfall] }, [account()], 0)).toBeNull();
  });

  // Joint brackets tax the partner less, which leaves more left over and a smaller gap.
  it.each([
    { filingStatus: "SINGLE" as const, flow: 1_821, gap: 162_000 },
    { filingStatus: "MARRIED_JOINT" as const, flow: 4_294, gap: 145_000 },
  ])(
    "does not let a working partner's 401(k) deposits hide the shortfall ($filingStatus)",
    ({ filingStatus, flow, gap }) => {
      const years = (amount: number) => Array<number>(20).fill(amount);
      const partner = person({
        id: "b",
        birthYear: 1977,
        retireAge: 65,
        salary: 80_000,
        healthcarePre65: 0,
        ownContributions: years(20_000),
        pretaxContributions: years(20_000),
        employerContributions: years(5_000),
      });
      const household = {
        ...early(),
        annualSpending: 70_000,
        filingStatus,
        people: [...early().people, partner],
      };
      expect(yearlyCashFlows(household, 0)[2030 - 2027]).toBeCloseTo(flow, -1);
      const result = earlyAccessGap(household, [account()], 0);
      expect(Math.abs((result?.gap ?? 0) - gap)).toBeLessThanOrEqual(1_000);
      expect(result).toMatchObject({ fromYear: 2030, untilYear: 2036 });
    },
  );

  it("starts from the shifted retirement year", () => {
    expect(earlyAccessGap(early(), [account()], 2)).toEqual({
      gap: 165_000,
      fromYear: 2032,
      untilYear: 2036,
    });
  });

  it("checks an at-home partner under 60 who owns the locked account", () => {
    const earner = person({ ownContributions: [], healthcarePre65: 0 }); // born 1967, retires 2029
    const home = person({
      id: "h",
      birthYear: 1977,
      salary: 0,
      ownContributions: [],
      healthcarePre65: 0,
    });
    const household = input({ startingBalance: 400_000, people: [earner, home] });
    expect(earlyAccessGap(household, [account({ ownerId: "h" })], 0)).toEqual({
      gap: 264_000,
      fromYear: 2029,
      untilYear: 2036,
    });
  });

  it("has nothing to check without accounts", () => {
    expect(earlyAccessGap(early(), [], 0)).toBeNull();
  });
});
