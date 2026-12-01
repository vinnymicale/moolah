import { prisma } from "@/lib/prisma";
import { toNumber } from "@/lib/money";
import { isoDay } from "@/lib/card-rewards/rank";
import { daysUntil, isRelevant } from "@/lib/offers/rank";

export interface CardOfferDTO {
  id: string;
  merchant: string;
  value: string;
  valuePercent: number | null;
  valueAmount: number | null;
  minSpend: number | null;
  // null when the issuer gave no parseable expiry.
  expiresOn: string | null;
  daysLeft: number | null;
  cardLabel: string;
  accountId: string | null;
  accountName: string | null;
  relevanceScore: number;
  matchedTxnCount: number;
  matchedTxnTotal: number;
  lastSeenAt: string | null;
  pinned: boolean;
  hidden: boolean;
}

export interface CardOffersDTO {
  relevant: CardOfferDTO[];
  // Still live, but below the threshold. The UI tucks these behind a disclosure.
  other: CardOfferDTO[];
  hidden: CardOfferDTO[];
  // Card labels from an import that matched no account.
  unmatchedCards: string[];
}

// Expiring soonest first, then by score. Undated offers sort last.
function byUrgencyThenScore(a: CardOfferDTO, b: CardOfferDTO): number {
  if (a.daysLeft !== null && b.daysLeft !== null && a.daysLeft !== b.daysLeft) {
    return a.daysLeft - b.daysLeft;
  }
  if (a.daysLeft === null && b.daysLeft !== null) return 1;
  if (a.daysLeft !== null && b.daysLeft === null) return -1;
  if (a.relevanceScore !== b.relevanceScore) return b.relevanceScore - a.relevanceScore;
  return a.merchant.localeCompare(b.merchant);
}

export async function getCardOffers(householdId: string, today = new Date()): Promise<CardOffersDTO> {
  const startOfDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));

  const rows = await prisma.cardOffer.findMany({
    where: {
      householdId,
      usedAt: null,
      OR: [{ expiresOn: null }, { expiresOn: { gte: startOfDay } }],
    },
    include: { financialAccount: { select: { id: true, name: true } } },
  });

  const offers = rows.map((row): CardOfferDTO => ({
    id: row.id,
    merchant: row.merchant,
    value: row.value,
    valuePercent: row.valuePercent === null ? null : toNumber(row.valuePercent),
    valueAmount: row.valueAmount === null ? null : toNumber(row.valueAmount),
    minSpend: row.minSpend === null ? null : toNumber(row.minSpend),
    expiresOn: row.expiresOn ? isoDay(row.expiresOn) : null,
    daysLeft: row.expiresOn ? daysUntil(row.expiresOn, today) : null,
    cardLabel: row.cardLabel,
    accountId: row.financialAccount?.id ?? null,
    accountName: row.financialAccount?.name ?? null,
    relevanceScore: row.relevanceScore,
    matchedTxnCount: row.matchedTxnCount,
    matchedTxnTotal: toNumber(row.matchedTxnTotal),
    lastSeenAt: row.lastSeenAt ? isoDay(row.lastSeenAt) : null,
    pinned: row.pinned,
    hidden: row.hidden,
  }));

  const relevant: CardOfferDTO[] = [];
  const other: CardOfferDTO[] = [];
  const hidden: CardOfferDTO[] = [];
  for (const offer of offers) {
    if (offer.hidden) hidden.push(offer);
    else if (offer.pinned || isRelevant(offer.relevanceScore)) relevant.push(offer);
    else other.push(offer);
  }

  relevant.sort(byUrgencyThenScore);
  other.sort(byUrgencyThenScore);
  hidden.sort(byUrgencyThenScore);

  const unmatchedCards = [
    ...new Set(offers.filter((o) => o.accountId === null).map((o) => o.cardLabel)),
  ].sort();

  return { relevant, other, hidden, unmatchedCards };
}
