import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { addUTCDays, isoDay, parseISODay } from "@/lib/dates";
import { RELEVANT_SCORE } from "@/lib/offers/rank";
import type { TriggerDef, TriggerEvent } from "../types";

const DAY_MS = 86_400_000;

export const offerExpiring: TriggerDef = {
  id: "offer-expiring",
  label: "Card offer expiring",
  description: "A card offer you haven't used expires within N days.",
  group: "offers",
  modes: ["sweep"],
  severity: "info",
  paramsSchema: z.object({
    days: z.number().int().min(1).max(60).default(7),
    minScore: z.number().int().min(0).max(100).default(RELEVANT_SCORE),
  }),
  paramFields: [
    { key: "days", label: "Days ahead", kind: "number", min: 1, max: 60 },
    { key: "minScore", label: "Minimum relevance", kind: "number", min: 0, max: 100 },
  ],
  variables: [
    { name: "merchant", description: "Merchant name" },
    { name: "value", description: "Offer value as the issuer wrote it" },
    { name: "card", description: "Card the offer sits on" },
    { name: "expires", description: "Expiry date (YYYY-MM-DD)" },
    { name: "daysLeft", description: "Days until it expires" },
  ],
  defaultTemplate: {
    title: "{{merchant}} offer expires in {{daysLeft}} days",
    body: "{{value}} at {{merchant}} on your {{card}} - expires {{expires}}. Worth using?",
  },
  sampleVars: {
    merchant: "Whole Foods Market",
    value: "10% back",
    card: "Freedom Flex",
    expires: "2026-12-15",
    daysLeft: "5",
  },
  async evaluate(ctx) {
    const { days, minScore } = ctx.params as { days: number; minScore: number };
    const today = parseISODay(ctx.todayISO);
    const horizon = addUTCDays(today, days);

    const offers = await prisma.cardOffer.findMany({
      where: {
        householdId: ctx.householdId,
        usedAt: null,
        hidden: false,
        relevanceScore: { gte: minScore },
        expiresOn: { gte: today, lte: horizon },
      },
      include: { financialAccount: { select: { name: true } } },
    });

    const events: TriggerEvent[] = [];
    for (const offer of offers) {
      const expires = offer.expiresOn!;
      events.push({
        dedupeKey: `offer-expiring:${offer.id}:${isoDay(expires)}`,
        vars: {
          merchant: offer.merchant,
          value: offer.value,
          card: offer.financialAccount?.name ?? offer.cardLabel,
          expires: isoDay(expires),
          daysLeft: String(Math.round((expires.getTime() - today.getTime()) / DAY_MS)),
        },
      });
    }
    return events;
  },
};
