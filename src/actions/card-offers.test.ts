import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/household", () => ({ requireCapability: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/offers/match", async () => {
  const actual = await vi.importActual<typeof import("@/lib/offers/match")>("@/lib/offers/match");
  return { ...actual, refreshOfferRelevance: vi.fn().mockResolvedValue(0) };
});

const demoMode = { value: false };
vi.mock("@/lib/demo-guard", () => ({ isDemoMode: () => demoMode.value }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    financialAccount: { findMany: vi.fn(), findFirst: vi.fn() },
    cardOffer: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

import {
  assignOfferCardAction,
  importCardOffersAction,
  setOfferHiddenAction,
  setOfferPinnedAction,
  setOfferUsedAction,
} from "./card-offers";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { refreshOfferRelevance } from "@/lib/offers/match";

const capability = vi.mocked(requireCapability);
const accounts = vi.mocked(prisma.financialAccount);
const offers = vi.mocked(prisma.cardOffer);

const payload = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    source: "chase-offers",
    exportedAt: "2026-12-01T10:00:00.000Z",
    offers: [
      { merchant: "Whole Foods", value: "10% back", card: "FREEDOM FLEX (...1234)", expires: "2026-12-31" },
    ],
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  demoMode.value = false;
  capability.mockResolvedValue({ userId: "u1", householdId: "h1" } as Awaited<ReturnType<typeof requireCapability>>);
  accounts.findMany.mockResolvedValue([{ id: "a1", name: "Freedom Flex (...1234)" }] as never);
  accounts.findFirst.mockResolvedValue({ id: "a1" } as never);
  offers.findUnique.mockResolvedValue(null as never);
  offers.findFirst.mockResolvedValue({ id: "o1", merchant: "Whole Foods" } as never);
  offers.findMany.mockResolvedValue([] as never);
  offers.create.mockResolvedValue({ id: "o1" } as never);
  offers.update.mockResolvedValue({ id: "o1" } as never);
  offers.updateMany.mockResolvedValue({ count: 1 } as never);
});

describe("importCardOffersAction", () => {
  it("requires the offers capability", async () => {
    await importCardOffersAction(payload());
    expect(capability).toHaveBeenCalledWith("MANAGE_OFFERS");
  });

  it("creates an offer and matches it to the card by last four", async () => {
    const result = await importCardOffersAction(payload());
    expect(result).toEqual({
      ok: true,
      data: { imported: 1, updated: 0, expired: 0, unmatchedCards: [] },
    });
    expect(offers.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        householdId: "h1",
        cardLabel: "FREEDOM FLEX (...1234)",
        merchantKey: "whole foods",
        value: "10% back",
        financialAccountId: "a1",
        source: "CHASE",
        merchant: "Whole Foods",
        valuePercent: 10,
        valueAmount: null,
      }),
    });
    expect(refreshOfferRelevance).toHaveBeenCalledWith("h1");
  });

  it("updates rather than duplicates on a second import of the same offer", async () => {
    offers.findUnique.mockResolvedValue({ id: "o1" } as never);
    const result = await importCardOffersAction(payload());
    expect(result).toMatchObject({ ok: true, data: { imported: 0, updated: 1 } });
    expect(offers.create).not.toHaveBeenCalled();
    const data = offers.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).not.toHaveProperty("pinned");
    expect(data).not.toHaveProperty("hidden");
    expect(data).not.toHaveProperty("usedAt");
  });

  it("reports a card label it cannot match to an account", async () => {
    accounts.findMany.mockResolvedValue([] as never);
    const result = await importCardOffersAction(payload());
    expect(result).toMatchObject({ ok: true, data: { unmatchedCards: ["FREEDOM FLEX (...1234)"] } });
    expect(offers.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ financialAccountId: null }),
    });
  });

  it("retires an offer the scrape no longer lists on a scraped card", async () => {
    offers.findMany.mockResolvedValue([
      { id: "gone", cardLabel: "FREEDOM FLEX (...1234)", merchantKey: "old merchant", value: "5% back" },
      { id: "kept", cardLabel: "FREEDOM FLEX (...1234)", merchantKey: "whole foods", value: "10% back" },
    ] as never);
    const result = await importCardOffersAction(payload());
    expect(result).toMatchObject({ ok: true, data: { expired: 1 } });
    expect(offers.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["gone"] } },
      data: { expiresOn: expect.any(Date) },
    });
  });

  it("leaves cards absent from the export alone", async () => {
    await importCardOffersAction(payload());
    const where = offers.findMany.mock.calls.at(-1)![0]!.where as Record<string, unknown>;
    expect(where.cardLabel).toEqual({ in: ["FREEDOM FLEX (...1234)"] });
  });

  it("audits the import", async () => {
    await importCardOffersAction(payload());
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "offers.import", summary: "1 new, 0 updated, 0 retired" }),
    );
  });

  it("rejects text that isn't JSON", async () => {
    const result = await importCardOffersAction("not json at all");
    expect(result).toMatchObject({ ok: false });
    expect(result.ok === false && result.error).toMatch(/valid JSON/);
  });

  it("rejects an export from another issuer", async () => {
    const result = await importCardOffersAction(payload({ source: "amex-offers" }));
    expect(result).toMatchObject({ ok: false });
    expect(offers.create).not.toHaveBeenCalled();
  });

  it("rejects an export with no offers", async () => {
    const result = await importCardOffersAction(payload({ offers: [] }));
    expect(result.ok === false && result.error).toMatch(/no offers/);
  });

  it("skips an offer whose merchant normalizes to nothing", async () => {
    const result = await importCardOffersAction(
      payload({ offers: [{ merchant: "###", value: "10% back", card: "FREEDOM FLEX (...1234)", expires: null }] }),
    );
    expect(result).toMatchObject({ ok: true, data: { imported: 0 } });
    expect(offers.create).not.toHaveBeenCalled();
  });

  it("does nothing in demo mode", async () => {
    demoMode.value = true;
    const result = await importCardOffersAction(payload());
    expect(result).toEqual({ ok: true, data: { imported: 0, updated: 0, expired: 0, unmatchedCards: [] } });
    expect(capability).not.toHaveBeenCalled();
    expect(offers.create).not.toHaveBeenCalled();
  });
});

describe("offer flags", () => {
  it("drops the pin when an offer is hidden", async () => {
    await setOfferHiddenAction("o1", true);
    expect(offers.update).toHaveBeenCalledWith({
      where: { id: "o1" },
      data: { hidden: true, pinned: false },
    });
  });

  it("leaves the pin alone when an offer is unhidden", async () => {
    await setOfferHiddenAction("o1", false);
    expect(offers.update).toHaveBeenCalledWith({
      where: { id: "o1" },
      data: { hidden: false, pinned: undefined },
    });
  });

  it("unhides an offer that gets pinned", async () => {
    await setOfferPinnedAction("o1", true);
    expect(offers.update).toHaveBeenCalledWith({
      where: { id: "o1" },
      data: { pinned: true, hidden: false },
    });
  });

  it("refuses an offer from another household", async () => {
    offers.findFirst.mockResolvedValue(null as never);
    const result = await setOfferPinnedAction("o1", true);
    expect(result.ok === false && result.error).toBe("Offer not found");
    expect(offers.update).not.toHaveBeenCalled();
  });

  it("audits marking an offer used, but not un-marking it", async () => {
    await setOfferUsedAction("o1", true);
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "offers.used", summary: "Whole Foods" }),
    );
    vi.mocked(recordAudit).mockClear();
    await setOfferUsedAction("o1", false);
    expect(offers.update).toHaveBeenLastCalledWith({ where: { id: "o1" }, data: { usedAt: null } });
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("does nothing in demo mode", async () => {
    demoMode.value = true;
    expect(await setOfferHiddenAction("o1", true)).toEqual({ ok: true });
    expect(await setOfferPinnedAction("o1", true)).toEqual({ ok: true });
    expect(await setOfferUsedAction("o1", true)).toEqual({ ok: true });
    expect(offers.update).not.toHaveBeenCalled();
  });
});

describe("assignOfferCardAction", () => {
  it("moves every offer carrying that label", async () => {
    offers.updateMany.mockResolvedValue({ count: 3 } as never);
    const result = await assignOfferCardAction("FREEDOM FLEX (...1234)", "a1");
    expect(result).toMatchObject({ ok: true });
    expect(offers.updateMany).toHaveBeenCalledWith({
      where: { householdId: "h1", cardLabel: "FREEDOM FLEX (...1234)" },
      data: { financialAccountId: "a1" },
    });
  });

  it("refuses an account from another household", async () => {
    accounts.findFirst.mockResolvedValue(null as never);
    const result = await assignOfferCardAction("FREEDOM FLEX (...1234)", "a1");
    expect(result.ok === false && result.error).toBe("Account not found");
    expect(offers.updateMany).not.toHaveBeenCalled();
  });

  it("complains when the label matches nothing", async () => {
    offers.updateMany.mockResolvedValue({ count: 0 } as never);
    const result = await assignOfferCardAction("UNKNOWN CARD", "a1");
    expect(result.ok === false && result.error).toBe("No offers for that card");
  });

  it("does nothing in demo mode", async () => {
    demoMode.value = true;
    expect(await assignOfferCardAction("FREEDOM FLEX (...1234)", "a1")).toEqual({ ok: true });
    expect(offers.updateMany).not.toHaveBeenCalled();
  });
});
