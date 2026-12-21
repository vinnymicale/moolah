import { prisma } from "@/lib/prisma";
import { toNumber } from "@/lib/money";
import { scoreOffer, type ScoreInput } from "./rank";

// Days of history that count as a recent match.
export const RECENT_DAYS = 180;

const SUFFIXES = new Set(["inc", "llc", "co", "corp", "ltd"]);

// "CUMBERLAND FARMS #4821" -> "cumberland farms", "Turo Inc." -> "turo".
export function normalizeMerchant(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0 && !/^\d+$/.test(t) && !SUFFIXES.has(t))
    .join(" ");
}

function tokens(key: string): string[] {
  return key.split(" ").filter(Boolean);
}

// True when every token of `needle` appears in `haystack` in order. Keys under
// 4 characters require exact equality so "bp" doesn't match "bp gas station".
function subsequence(needle: string[], haystack: string[]): boolean {
  if (needle.length === 0) return false;
  let i = 0;
  for (const t of haystack) {
    if (t === needle[i]) i += 1;
    if (i === needle.length) return true;
  }
  return false;
}

export function merchantMatches(offerKey: string, descriptionKey: string): boolean {
  if (!offerKey || !descriptionKey) return false;
  if (offerKey.length < 4 || descriptionKey.length < 4) return offerKey === descriptionKey;
  const a = tokens(offerKey);
  const b = tokens(descriptionKey);
  return subsequence(a, b) || subsequence(b, a);
}

export interface TxnForMatch {
  description: string;
  amount: number;
  date: Date;
}

export interface OfferMatchResult {
  matchedTxnCount: number;
  matchedTxnTotal: number;
  lastSeenAt: Date | null;
  // Matches older than RECENT_DAYS, which still prove the merchant is used.
  staleMatch: boolean;
}

export function matchOffer(offerKey: string, txns: TxnForMatch[], today: Date): OfferMatchResult {
  const cutoff = new Date(today.getTime() - RECENT_DAYS * 86_400_000);
  let count = 0;
  let total = 0;
  let last: Date | null = null;
  let stale = false;

  for (const txn of txns) {
    if (!merchantMatches(offerKey, normalizeMerchant(txn.description))) continue;
    if (txn.date < cutoff) {
      stale = true;
      continue;
    }
    count += 1;
    total += Math.abs(txn.amount);
    if (!last || txn.date > last) last = txn.date;
  }

  return { matchedTxnCount: count, matchedTxnTotal: total, lastSeenAt: last, staleMatch: stale };
}

export function medianMerchantSpend(txns: TxnForMatch[]): number {
  const byMerchant = new Map<string, number>();
  for (const txn of txns) {
    const key = normalizeMerchant(txn.description);
    if (!key) continue;
    byMerchant.set(key, (byMerchant.get(key) ?? 0) + Math.abs(txn.amount));
  }
  const totals = [...byMerchant.values()].sort((a, b) => a - b);
  if (totals.length === 0) return 0;
  const mid = Math.floor(totals.length / 2);
  return totals.length % 2 === 0 ? (totals[mid - 1] + totals[mid]) / 2 : totals[mid];
}

// Recomputes the denormalized relevance counters for every offer in a
// household. One pass over recent transactions, matched in memory: the offer
// count is in the low hundreds, so this beats a query per offer.
export async function refreshOfferRelevance(householdId: string, today = new Date()): Promise<number> {
  const since = new Date(today.getTime() - 3 * RECENT_DAYS * 86_400_000);
  const [offers, rows] = await Promise.all([
    prisma.cardOffer.findMany({
      where: { householdId },
      select: { id: true, merchantKey: true, valuePercent: true, valueAmount: true, expiresOn: true },
    }),
    prisma.transaction.findMany({
      where: { householdId, type: "EXPENSE", amount: { gt: 0 }, isTransfer: false, date: { gte: since } },
      select: { description: true, amount: true, date: true },
    }),
  ]);

  const txns: TxnForMatch[] = rows.map((r) => ({
    description: r.description,
    amount: toNumber(r.amount),
    date: r.date,
  }));
  const median = medianMerchantSpend(txns);

  await Promise.all(
    offers.map((offer) => {
      const result = matchOffer(offer.merchantKey, txns, today);
      const input: ScoreInput = {
        matchedTxnCount: result.matchedTxnCount,
        matchedTxnTotal: result.matchedTxnTotal,
        staleMatch: result.staleMatch,
        valuePercent: offer.valuePercent === null ? null : toNumber(offer.valuePercent),
        valueAmount: offer.valueAmount === null ? null : toNumber(offer.valueAmount),
        expiresOn: offer.expiresOn,
        medianMerchantSpend: median,
      };
      return prisma.cardOffer.update({
        where: { id: offer.id },
        data: {
          matchedTxnCount: result.matchedTxnCount,
          matchedTxnTotal: result.matchedTxnTotal,
          lastSeenAt: result.lastSeenAt,
          relevanceScore: scoreOffer(input, today),
        },
      });
    }),
  );

  return offers.length;
}
