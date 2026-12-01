// Expiry is a filter, not a delete: an offer past its date drops out of the UI
// and out of notifications but the row stays, so "did I ever use that one?"
// stays answerable. This sweep is what finally removes it, late enough that a
// re-import can't resurrect something the user already watched lapse.

import { prisma } from "@/lib/prisma";

export const OFFER_GRACE_DAYS = 60;

function startOfDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/**
 * Delete offers that expired more than OFFER_GRACE_DAYS ago. `householdId`
 * scopes to one ledger; omit it to clean every household. Offers with no
 * expiry date are never touched, since nothing says they lapsed.
 */
export async function cleanupExpiredOffers(opts: {
  householdId?: string;
  now?: Date;
} = {}): Promise<number> {
  const today = startOfDay(opts.now ?? new Date());
  const cutoff = new Date(today.getTime() - OFFER_GRACE_DAYS * 86_400_000);

  const { count } = await prisma.cardOffer.deleteMany({
    where: {
      ...(opts.householdId ? { householdId: opts.householdId } : {}),
      expiresOn: { lt: cutoff },
    },
  });
  return count;
}
