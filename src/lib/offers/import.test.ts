import { describe, expect, it } from "vitest";
import {
  cardLast4,
  normalizeCardName,
  offerPayloadSchema,
  parseExpiresOn,
  parseOfferValue,
} from "./import";

const payload = (over: Record<string, unknown> = {}) => ({
  source: "chase-offers",
  exportedAt: "2026-12-01T10:00:00.000Z",
  offers: [{ merchant: "Whole Foods", value: "10% back", card: "FREEDOM FLEX (...1234)", expires: "2026-12-31" }],
  ...over,
});

describe("offerPayloadSchema", () => {
  it("accepts what the bookmarklet produces", () => {
    const parsed = offerPayloadSchema.safeParse(payload());
    expect(parsed.success).toBe(true);
  });

  it("rejects an export from somewhere else", () => {
    const parsed = offerPayloadSchema.safeParse(payload({ source: "amex-offers" }));
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0].message).toMatch(/Chase Offers export/);
  });

  it("rejects a malformed expiry", () => {
    const offers = [{ merchant: "A", value: "5%", card: "C", expires: "12/31/2026" }];
    const parsed = offerPayloadSchema.safeParse(payload({ offers }));
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0].message).toMatch(/2026-12-31/);
  });

  it("allows a null expiry", () => {
    const offers = [{ merchant: "A", value: "5%", card: "C", expires: null }];
    expect(offerPayloadSchema.safeParse(payload({ offers })).success).toBe(true);
  });

  it("rejects an offer missing its merchant", () => {
    const offers = [{ merchant: "", value: "5%", card: "C", expires: null }];
    expect(offerPayloadSchema.safeParse(payload({ offers })).success).toBe(false);
  });

  it("accepts an empty offer list, leaving the complaint to the action", () => {
    expect(offerPayloadSchema.safeParse(payload({ offers: [] })).success).toBe(true);
  });
});

describe("parseOfferValue", () => {
  it("reads a percentage", () => {
    expect(parseOfferValue("10% cash back")).toEqual({ valuePercent: 10, valueAmount: null, minSpend: null });
  });

  it("reads a fractional percentage", () => {
    expect(parseOfferValue("2.5% back")).toMatchObject({ valuePercent: 2.5 });
  });

  it("reads a flat dollar amount", () => {
    expect(parseOfferValue("$15 cash back")).toEqual({ valuePercent: null, valueAmount: 15, minSpend: null });
  });

  it("separates the reward from the spend threshold", () => {
    expect(parseOfferValue("$20 back on $100+")).toEqual({ valuePercent: null, valueAmount: 20, minSpend: 100 });
  });

  it("ignores thousands separators", () => {
    expect(parseOfferValue("$1,500 back")).toMatchObject({ valueAmount: 1500 });
  });

  it("leaves everything null when nothing parses", () => {
    expect(parseOfferValue("Special offer")).toEqual({ valuePercent: null, valueAmount: null, minSpend: null });
  });
});

describe("parseExpiresOn", () => {
  it("parses a day as UTC midnight", () => {
    expect(parseExpiresOn("2026-12-31")?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
  });

  it("passes null through", () => {
    expect(parseExpiresOn(null)).toBeNull();
  });

  it("returns null for garbage", () => {
    expect(parseExpiresOn("not-a-date")).toBeNull();
  });
});

describe("cardLast4", () => {
  it("pulls digits out of Chase's parenthesized label", () => {
    expect(cardLast4("FREEDOM FLEX (...1234)")).toBe("1234");
  });

  it("pulls trailing digits with no parentheses", () => {
    expect(cardLast4("Sapphire Preferred 5678")).toBe("5678");
  });

  it("returns null when the label has no digits", () => {
    expect(cardLast4("Freedom Unlimited")).toBeNull();
  });
});

describe("normalizeCardName", () => {
  it("strips digits and punctuation", () => {
    expect(normalizeCardName("FREEDOM FLEX (...1234)")).toBe("freedom flex");
  });

  it("collapses whitespace", () => {
    expect(normalizeCardName("  Sapphire   Preferred  ")).toBe("sapphire preferred");
  });

  it("returns an empty string for a label that is only digits", () => {
    expect(normalizeCardName("1234")).toBe("");
  });
});
