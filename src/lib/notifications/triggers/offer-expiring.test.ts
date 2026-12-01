import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { RELEVANT_SCORE } from "@/lib/offers/rank";
import type { TriggerContext } from "../types";
import { offerExpiring } from "./offer-expiring";

vi.mock("@/lib/prisma", () => ({
  prisma: { cardOffer: { findMany: vi.fn() } },
}));

const ctx = (over: Partial<TriggerContext> = {}): TriggerContext => ({
  userId: "u1",
  householdId: "h1",
  params: { days: 7, minScore: RELEVANT_SCORE },
  todayISO: "2026-12-01",
  now: new Date("2026-12-01T12:00:00Z"),
  event: { kind: "sweep" },
  ...over,
} as TriggerContext);

const offer = (over: Record<string, unknown> = {}) => ({
  id: "o1",
  merchant: "Whole Foods Market",
  value: "10% back",
  cardLabel: "FREEDOM FLEX (...1234)",
  expiresOn: new Date("2026-12-05T00:00:00Z"),
  financialAccount: { name: "Freedom Flex" },
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("offer-expiring", () => {
  it("fires once per offer inside the window", async () => {
    vi.mocked(prisma.cardOffer.findMany).mockResolvedValue([offer()] as never);
    const events = await offerExpiring.evaluate(ctx());
    expect(events).toEqual([
      {
        dedupeKey: "offer-expiring:o1:2026-12-05",
        vars: {
          merchant: "Whole Foods Market",
          value: "10% back",
          card: "Freedom Flex",
          expires: "2026-12-05",
          daysLeft: "4",
        },
      },
    ]);
  });

  it("queries only live, unused, visible, relevant offers in the window", async () => {
    vi.mocked(prisma.cardOffer.findMany).mockResolvedValue([] as never);
    await offerExpiring.evaluate(ctx({ params: { days: 14, minScore: 40 } }));
    const where = vi.mocked(prisma.cardOffer.findMany).mock.calls[0][0]!.where as Record<string, unknown>;
    expect(where).toMatchObject({
      householdId: "h1",
      usedAt: null,
      hidden: false,
      relevanceScore: { gte: 40 },
    });
    expect(where.expiresOn).toEqual({
      gte: new Date("2026-12-01T00:00:00Z"),
      lte: new Date("2026-12-15T00:00:00Z"),
    });
  });

  it("falls back to the scraped card label when no account is matched", async () => {
    vi.mocked(prisma.cardOffer.findMany).mockResolvedValue([
      offer({ financialAccount: null }),
    ] as never);
    const [event] = await offerExpiring.evaluate(ctx());
    expect(event.vars.card).toBe("FREEDOM FLEX (...1234)");
  });

  it("keys on the expiry date so a re-sweep dedupes", async () => {
    vi.mocked(prisma.cardOffer.findMany).mockResolvedValue([offer()] as never);
    const first = await offerExpiring.evaluate(ctx());
    const second = await offerExpiring.evaluate(ctx({ todayISO: "2026-12-02", now: new Date("2026-12-02T12:00:00Z") }));
    expect(second[0].dedupeKey).toBe(first[0].dedupeKey);
    expect(second[0].vars.daysLeft).toBe("3");
  });

  it("is silent when nothing is expiring", async () => {
    vi.mocked(prisma.cardOffer.findMany).mockResolvedValue([] as never);
    expect(await offerExpiring.evaluate(ctx())).toEqual([]);
  });

  it("only runs on sweeps", () => {
    expect(offerExpiring.modes).toEqual(["sweep"]);
    expect(offerExpiring.group).toBe("offers");
  });
});
