// Scores a card offer 0-100 from the counters stored on its row. Pure: the
// caller does the matching and hands over the results.

export interface ScoreInput {
  matchedTxnCount: number;
  matchedTxnTotal: number;
  staleMatch: boolean;
  valuePercent: number | null;
  valueAmount: number | null;
  expiresOn: Date | null;
  medianMerchantSpend: number;
}

// Offers below this land in the "More offers" disclosure instead of the list.
export const RELEVANT_SCORE = 25;

export const EXPIRING_SOON_DAYS = 14;

function recencyPoints(count: number, stale: boolean): number {
  if (count >= 6) return 45;
  if (count >= 3) return 35;
  if (count === 2) return 25;
  if (count === 1) return 15;
  return stale ? 15 : 0;
}

function spendPoints(total: number, median: number): number {
  if (total <= 0 || median <= 0) return 0;
  return Math.min(20, Math.round((total / median) * 10));
}

function valuePoints(input: ScoreInput): number {
  const { valueAmount, valuePercent, medianMerchantSpend } = input;
  if (valueAmount !== null && valueAmount > 0) {
    return Math.min(20, Math.round((valueAmount / 25) * 20));
  }
  if (valuePercent !== null && valuePercent > 0) {
    // A percentage is only worth what you'd spend there, so lean on the
    // household's typical merchant spend when this merchant has no history.
    const basis = input.matchedTxnTotal > 0 ? input.matchedTxnTotal : medianMerchantSpend;
    const dollars = (valuePercent / 100) * basis;
    return Math.min(20, Math.round((dollars / 25) * 20));
  }
  return 0;
}

export function daysUntil(expiresOn: Date, today: Date): number {
  const a = Date.UTC(expiresOn.getUTCFullYear(), expiresOn.getUTCMonth(), expiresOn.getUTCDate());
  const b = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((a - b) / 86_400_000);
}

function urgencyPoints(expiresOn: Date | null, today: Date): number {
  if (!expiresOn) return 0;
  const days = daysUntil(expiresOn, today);
  return days >= 0 && days <= EXPIRING_SOON_DAYS ? 10 : 0;
}

export function scoreOffer(input: ScoreInput, today: Date): number {
  const score =
    recencyPoints(input.matchedTxnCount, input.staleMatch) +
    spendPoints(input.matchedTxnTotal, input.medianMerchantSpend) +
    valuePoints(input) +
    urgencyPoints(input.expiresOn, today);
  return Math.max(0, Math.min(100, score));
}

export function isRelevant(score: number): boolean {
  return score >= RELEVANT_SCORE;
}
