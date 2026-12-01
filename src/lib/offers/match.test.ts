import { describe, it, expect } from "vitest";
import {
  RECENT_DAYS,
  matchOffer,
  medianMerchantSpend,
  merchantMatches,
  normalizeMerchant,
  type TxnForMatch,
} from "./match";

const today = new Date("2026-11-10T15:00:00Z");

function txn(over: Partial<TxnForMatch> = {}): TxnForMatch {
  return {
    description: "CUMBERLAND FARMS #4821",
    amount: -40,
    date: new Date("2026-11-01T00:00:00Z"),
    ...over,
  };
}

function daysAgo(n: number): Date {
  return new Date(today.getTime() - n * 86_400_000);
}

describe("normalizeMerchant", () => {
  it("drops store numbers and punctuation", () => {
    expect(normalizeMerchant("CUMBERLAND FARMS #4821")).toBe("cumberland farms");
  });

  it("drops corporate suffixes", () => {
    expect(normalizeMerchant("Turo Inc.")).toBe("turo");
    expect(normalizeMerchant("Acme Holdings LLC")).toBe("acme holdings");
  });

  it("collapses whitespace", () => {
    expect(normalizeMerchant("  SQ *THE   COFFEE  BAR ")).toBe("sq the coffee bar");
  });

  it("returns empty for a purely numeric description", () => {
    expect(normalizeMerchant("12345 #99")).toBe("");
  });
});

describe("merchantMatches", () => {
  it("finds the offer merchant inside a longer description", () => {
    expect(merchantMatches("turo", "turo car rental")).toBe(true);
  });

  it("matches in the other direction too", () => {
    expect(merchantMatches("cumberland farms store", "cumberland farms")).toBe(true);
  });

  it("requires the tokens in order", () => {
    expect(merchantMatches("farms cumberland", "cumberland farms")).toBe(false);
  });

  it("requires exact equality for short keys", () => {
    expect(merchantMatches("bp", "bp gas station")).toBe(false);
    expect(merchantMatches("bp", "bp")).toBe(true);
  });

  it("rejects an empty key on either side", () => {
    expect(merchantMatches("", "cumberland farms")).toBe(false);
    expect(merchantMatches("cumberland farms", "")).toBe(false);
  });

  it("rejects an unrelated merchant", () => {
    expect(merchantMatches("turo", "trader joes")).toBe(false);
  });
});

describe("matchOffer", () => {
  it("counts and totals recent matches", () => {
    const result = matchOffer(
      "cumberland farms",
      [txn({ amount: -40, date: daysAgo(5) }), txn({ amount: -25, date: daysAgo(30) }), txn({ description: "TRADER JOES", amount: -90 })],
      today,
    );
    expect(result.matchedTxnCount).toBe(2);
    expect(result.matchedTxnTotal).toBe(65);
    expect(result.staleMatch).toBe(false);
  });

  it("keeps the latest match date", () => {
    const result = matchOffer("cumberland farms", [txn({ date: daysAgo(30) }), txn({ date: daysAgo(5) })], today);
    expect(result.lastSeenAt).toEqual(daysAgo(5));
  });

  it("flags a match outside the recent window without counting it, the Turo case", () => {
    const result = matchOffer("turo", [txn({ description: "TURO INC", amount: -310, date: daysAgo(RECENT_DAYS + 20) })], today);
    expect(result.matchedTxnCount).toBe(0);
    expect(result.matchedTxnTotal).toBe(0);
    expect(result.lastSeenAt).toBeNull();
    expect(result.staleMatch).toBe(true);
  });

  it("reports both when a merchant has old and recent history", () => {
    const result = matchOffer(
      "turo",
      [txn({ description: "TURO", amount: -300, date: daysAgo(RECENT_DAYS + 5) }), txn({ description: "TURO", amount: -150, date: daysAgo(10) })],
      today,
    );
    expect(result.matchedTxnCount).toBe(1);
    expect(result.matchedTxnTotal).toBe(150);
    expect(result.staleMatch).toBe(true);
  });

  it("returns an empty result with no transactions", () => {
    expect(matchOffer("turo", [], today)).toEqual({
      matchedTxnCount: 0,
      matchedTxnTotal: 0,
      lastSeenAt: null,
      staleMatch: false,
    });
  });
});

describe("medianMerchantSpend", () => {
  it("groups by merchant before taking the median", () => {
    const txns = [
      txn({ description: "CUMBERLAND FARMS #1", amount: -30 }),
      txn({ description: "CUMBERLAND FARMS #2", amount: -30 }),
      txn({ description: "TRADER JOES", amount: -10 }),
      txn({ description: "TURO INC", amount: -200 }),
    ];
    // Totals per merchant: 10, 60, 200.
    expect(medianMerchantSpend(txns)).toBe(60);
  });

  it("averages the middle two for an even count", () => {
    const txns = [
      txn({ description: "A STORE", amount: -10 }),
      txn({ description: "B STORE", amount: -20 }),
      txn({ description: "C STORE", amount: -40 }),
      txn({ description: "D STORE", amount: -80 }),
    ];
    expect(medianMerchantSpend(txns)).toBe(30);
  });

  it("ignores descriptions that normalize to nothing", () => {
    expect(medianMerchantSpend([txn({ description: "#4821", amount: -50 }), txn({ description: "TURO", amount: -100 })])).toBe(100);
  });

  it("returns zero with no transactions", () => {
    expect(medianMerchantSpend([])).toBe(0);
  });
});
