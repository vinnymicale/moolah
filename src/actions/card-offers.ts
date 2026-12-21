"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import {
  cardLast4,
  normalizeCardName,
  offerPayloadSchema,
  parseExpiresOn,
  parseOfferValue,
} from "@/lib/offers/import";
import { normalizeMerchant, refreshOfferRelevance } from "@/lib/offers/match";

const OFFERS_PATH = "/accounts/offers";

export interface ImportSummary {
  imported: number;
  updated: number;
  expired: number;
  unmatchedCards: string[];
}

function startOfToday(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

// Chase labels a card by product name plus the last four. Prefer the digits,
// since two cards can share a product name, then fall back to the name itself.
function resolveAccount(
  label: string,
  accounts: { id: string; name: string }[],
): string | null {
  const last4 = cardLast4(label);
  if (last4) {
    const byDigits = accounts.filter((a) => cardLast4(a.name) === last4);
    if (byDigits.length === 1) return byDigits[0].id;
  }
  const key = normalizeCardName(label);
  if (!key) return null;
  const byName = accounts.filter((a) => {
    const name = normalizeCardName(a.name);
    return name === key || name.includes(key) || key.includes(name);
  });
  return byName.length === 1 ? byName[0].id : null;
}

export async function importCardOffersAction(json: string): Promise<ActionResult<ImportSummary>> {
  if (isDemoMode()) {
    return { ok: true, data: { imported: 0, updated: 0, expired: 0, unmatchedCards: [] } };
  }
  return run(async () => {
    const { userId, householdId } = await requireCapability("MANAGE_OFFERS");

    let raw: unknown;
    try {
      raw = JSON.parse(json);
    } catch {
      throw new UserError("That isn't valid JSON. Paste the whole output from the bookmarklet.");
    }
    const parsed = offerPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      throw new UserError(parsed.error.issues[0]?.message ?? "That export didn't look right");
    }
    if (parsed.data.offers.length === 0) throw new UserError("That export has no offers in it");

    const accounts = await prisma.financialAccount.findMany({
      where: { householdId, type: "CREDIT_CARD", archived: false },
      select: { id: true, name: true },
    });

    // A card picked for a label, by hand or by an earlier import, sticks.
    const assigned = new Map(
      (
        await prisma.cardOffer.findMany({
          where: { householdId, financialAccountId: { not: null } },
          select: { cardLabel: true, financialAccountId: true },
          distinct: ["cardLabel"],
        })
      ).map((o) => [o.cardLabel, o.financialAccountId]),
    );

    const today = startOfToday();
    const unmatchedCards = new Set<string>();
    const seen = new Set<string>();
    let imported = 0;
    let updated = 0;

    for (const offer of parsed.data.offers) {
      const cardLabel = offer.card.trim();
      const merchantKey = normalizeMerchant(offer.merchant);
      if (!merchantKey) continue;

      const financialAccountId = assigned.get(cardLabel) ?? resolveAccount(cardLabel, accounts);
      if (!financialAccountId) unmatchedCards.add(cardLabel);

      const value = offer.value.trim();
      const { valuePercent, valueAmount, minSpend } = parseOfferValue(value);
      seen.add(`${cardLabel}\u0000${merchantKey}\u0000${value}`);

      const existing = await prisma.cardOffer.findUnique({
        where: {
          householdId_cardLabel_merchantKey_value: { householdId, cardLabel, merchantKey, value },
        },
        select: { id: true },
      });

      // pinned, hidden, usedAt and firstImportedAt are the user's, so a
      // re-import only ever refreshes what Chase told us.
      const data = {
        financialAccountId,
        source: "CHASE" as const,
        merchant: offer.merchant.trim(),
        valuePercent,
        valueAmount,
        minSpend,
        expiresOn: parseExpiresOn(offer.expires),
      };

      if (existing) {
        await prisma.cardOffer.update({ where: { id: existing.id }, data });
        updated += 1;
      } else {
        await prisma.cardOffer.create({
          data: { householdId, cardLabel, merchantKey, value, ...data },
        });
        imported += 1;
      }
    }

    // An offer that's gone from a card we just scraped was used or pulled, so
    // retire it. Cards absent from this export are left alone.
    const scrapedCards = [...new Set(parsed.data.offers.map((o) => o.card.trim()))];
    const stale = await prisma.cardOffer.findMany({
      where: {
        householdId,
        cardLabel: { in: scrapedCards },
        OR: [{ expiresOn: null }, { expiresOn: { gte: today } }],
      },
      select: { id: true, cardLabel: true, merchantKey: true, value: true },
    });
    const staleIds = stale
      .filter((o) => !seen.has(`${o.cardLabel}\u0000${o.merchantKey}\u0000${o.value}`))
      .map((o) => o.id);
    if (staleIds.length > 0) {
      await prisma.cardOffer.updateMany({ where: { id: { in: staleIds } }, data: { expiresOn: today } });
    }

    await refreshOfferRelevance(householdId);

    await recordAudit({
      householdId,
      actorId: userId,
      action: "offers.import",
      entityType: "CardOffer",
      entityId: householdId,
      summary: `${imported} new, ${updated} updated, ${staleIds.length} retired`,
    });
    revalidatePath(OFFERS_PATH);

    return {
      imported,
      updated,
      expired: staleIds.length,
      unmatchedCards: [...unmatchedCards].sort(),
    };
  });
}

async function ownedOffer(offerId: string, householdId: string) {
  const offer = await prisma.cardOffer.findFirst({
    where: { id: offerId, householdId },
    select: { id: true, merchant: true },
  });
  if (!offer) throw new UserError("Offer not found");
  return offer;
}

export async function setOfferHiddenAction(offerId: string, hidden: boolean): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_OFFERS");
    const offer = await ownedOffer(offerId, householdId);
    await prisma.cardOffer.update({
      where: { id: offer.id },
      data: { hidden, pinned: hidden ? false : undefined },
    });
    revalidatePath(OFFERS_PATH);
  });
}

export async function setOfferPinnedAction(offerId: string, pinned: boolean): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_OFFERS");
    const offer = await ownedOffer(offerId, householdId);
    await prisma.cardOffer.update({
      where: { id: offer.id },
      data: { pinned, hidden: pinned ? false : undefined },
    });
    revalidatePath(OFFERS_PATH);
  });
}

export async function setOfferUsedAction(offerId: string, used: boolean): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { userId, householdId } = await requireCapability("MANAGE_OFFERS");
    const offer = await ownedOffer(offerId, householdId);
    await prisma.cardOffer.update({
      where: { id: offer.id },
      data: { usedAt: used ? new Date() : null },
    });
    if (used) {
      await recordAudit({
        householdId,
        actorId: userId,
        action: "offers.used",
        entityType: "CardOffer",
        entityId: offer.id,
        summary: offer.merchant,
      });
    }
    revalidatePath(OFFERS_PATH);
  });
}

// Every offer carrying the same card label moves together: the label is what the
// import matched on, so one reassignment fixes the whole card.
export async function assignOfferCardAction(cardLabel: string, accountId: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { householdId } = await requireCapability("MANAGE_OFFERS");
    const account = await prisma.financialAccount.findFirst({
      where: { id: accountId, householdId },
      select: { id: true },
    });
    if (!account) throw new UserError("Account not found");
    const { count } = await prisma.cardOffer.updateMany({
      where: { householdId, cardLabel },
      data: { financialAccountId: account.id },
    });
    if (count === 0) throw new UserError("No offers for that card");
    revalidatePath(OFFERS_PATH);
  });
}
