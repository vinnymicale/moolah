import { describe, it, expect } from "vitest";
import { RELEVANT_SCORE, daysUntil, isRelevant, scoreOffer, type ScoreInput } from "./rank";

const today = new Date("2026-11-10T15:00:00Z");

function input(over: Partial<ScoreInput> = {}): ScoreInput {
  return {
    matchedTxnCount: 0,
    matchedTxnTotal: 0,
    staleMatch: false,
    valuePercent: null,
    valueAmount: null,
    expiresOn: null,
    medianMerchantSpend: 100,
    ...over,
  };
}

describe("scoreOffer recency", () => {
  it("scores nothing with no history", () => {
    expect(scoreOffer(input(), today)).toBe(0);
  });

  it("steps up through the match bands", () => {
    const bands: [number, number][] = [
      [1, 15],
      [2, 25],
      [3, 35],
      [5, 35],
      [6, 45],
      [40, 45],
    ];
    for (const [count, points] of bands) {
      expect(scoreOffer(input({ matchedTxnCount: count }), today)).toBe(points);
    }
  });

  it("credits a stale-only match, the Turo case", () => {
    expect(scoreOffer(input({ staleMatch: true }), today)).toBe(15);
  });

  it("ignores staleMatch once there are recent matches", () => {
    const recent = scoreOffer(input({ matchedTxnCount: 2 }), today);
    expect(scoreOffer(input({ matchedTxnCount: 2, staleMatch: true }), today)).toBe(recent);
  });
});

describe("scoreOffer spend", () => {
  it("awards 10 at the household median", () => {
    const score = scoreOffer(input({ matchedTxnCount: 1, matchedTxnTotal: 100, medianMerchantSpend: 100 }), today);
    expect(score).toBe(25);
  });

  it("caps at 20 for twice the median and beyond", () => {
    const twice = scoreOffer(input({ matchedTxnCount: 1, matchedTxnTotal: 200, medianMerchantSpend: 100 }), today);
    const far = scoreOffer(input({ matchedTxnCount: 1, matchedTxnTotal: 5000, medianMerchantSpend: 100 }), today);
    expect(twice).toBe(35);
    expect(far).toBe(35);
  });

  it("awards nothing when the household has no spend history", () => {
    expect(scoreOffer(input({ matchedTxnCount: 1, matchedTxnTotal: 50, medianMerchantSpend: 0 }), today)).toBe(15);
  });
});

describe("scoreOffer value", () => {
  it("caps a dollar offer at 20 from $25 up", () => {
    expect(scoreOffer(input({ valueAmount: 25 }), today)).toBe(20);
    expect(scoreOffer(input({ valueAmount: 80 }), today)).toBe(20);
  });

  it("scales a smaller dollar offer", () => {
    expect(scoreOffer(input({ valueAmount: 5 }), today)).toBe(4);
  });

  it("values a percent offer against spend at that merchant", () => {
    // 10% of $500 = $50, over the $25 reference, so the value half caps at 20.
    // The median is set high so spend points stay at 1 and don't muddy the total.
    const score = scoreOffer(input({ valuePercent: 10, matchedTxnTotal: 500, medianMerchantSpend: 5000 }), today);
    expect(score).toBe(21);
  });

  it("falls back to the median when the merchant has no spend", () => {
    const score = scoreOffer(input({ valuePercent: 10, matchedTxnTotal: 0, medianMerchantSpend: 250 }), today);
    expect(score).toBe(20);
  });

  it("prefers valueAmount over valuePercent", () => {
    const score = scoreOffer(input({ valueAmount: 5, valuePercent: 100, medianMerchantSpend: 1000 }), today);
    expect(score).toBe(4);
  });

  it("ignores a zero or negative value", () => {
    expect(scoreOffer(input({ valueAmount: 0, valuePercent: 0 }), today)).toBe(0);
    expect(scoreOffer(input({ valueAmount: -5 }), today)).toBe(0);
  });
});

describe("scoreOffer urgency", () => {
  it("awards 10 inside the 14 day window", () => {
    expect(scoreOffer(input({ expiresOn: today }), today)).toBe(10);
    expect(scoreOffer(input({ expiresOn: new Date("2026-11-24T00:00:00Z") }), today)).toBe(10);
  });

  it("awards nothing further out or already past", () => {
    expect(scoreOffer(input({ expiresOn: new Date("2026-11-25T00:00:00Z") }), today)).toBe(0);
    expect(scoreOffer(input({ expiresOn: new Date("2026-11-09T00:00:00Z") }), today)).toBe(0);
  });
});

describe("scoreOffer total", () => {
  it("clamps at 100", () => {
    const score = scoreOffer(
      input({
        matchedTxnCount: 20,
        matchedTxnTotal: 10_000,
        valueAmount: 500,
        expiresOn: today,
        medianMerchantSpend: 50,
      }),
      today,
    );
    expect(score).toBe(95);
    expect(score).toBeLessThanOrEqual(100);
  });
});

describe("daysUntil", () => {
  it("counts across a month boundary", () => {
    expect(daysUntil(new Date("2026-12-01T00:00:00Z"), today)).toBe(21);
  });

  it("ignores the time of day", () => {
    expect(daysUntil(new Date("2026-11-10T01:00:00Z"), today)).toBe(0);
  });

  it("goes negative for a past date", () => {
    expect(daysUntil(new Date("2026-11-03T00:00:00Z"), today)).toBe(-7);
  });
});

describe("isRelevant", () => {
  it("admits a single match plus any spend", () => {
    expect(isRelevant(scoreOffer(input({ matchedTxnCount: 1, matchedTxnTotal: 100 }), today))).toBe(true);
  });

  it("rejects a stale match on its own", () => {
    expect(isRelevant(scoreOffer(input({ staleMatch: true }), today))).toBe(false);
  });

  it("admits a stale match paired with a strong value", () => {
    expect(isRelevant(scoreOffer(input({ staleMatch: true, valueAmount: 25 }), today))).toBe(true);
  });

  it("uses the documented threshold", () => {
    expect(RELEVANT_SCORE).toBe(25);
    expect(isRelevant(24)).toBe(false);
    expect(isRelevant(25)).toBe(true);
  });
});
