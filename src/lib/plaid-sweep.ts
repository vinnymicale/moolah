// Shared "sync the stale banks" logic, used by both the on-visit HTTP route
// (/api/plaid/sync-all, driven by AutoPlaidSync) and the background scheduler
// (src/lib/plaid-scheduler.ts). Keeping one implementation means the two paths
// can't drift on staleness, backoff, or error handling.

import { prisma } from "@/lib/prisma";
import { syncPlaidItem } from "@/lib/plaid-sync";
import { describePlaidError, type PlaidFailure } from "@/lib/plaid-errors";

// Only re-sync an item that hasn't synced within this window, so opening (or
// reloading) the app repeatedly doesn't hammer Plaid. Bank data rarely changes
// more than a few times a day.
export const STALE_MS = Number(process.env.PLAID_STALE_MS ?? 60 * 60 * 1000);

// After this many consecutive failures an item is only retried on the slower
// backoff schedule below, so a permanently broken connection (revoked login,
// closed account) doesn't get hammered every sweep or spam the sync-failing
// notification trigger. A manual/forced sync always ignores this.
export const FAILURE_BACKOFF_THRESHOLD = 3;
const BACKOFF_MS = 6 * 60 * 60 * 1000; // 6 hours

export type SweepTotals = {
  synced: number;
  failed: number;
  added: number;
  modified: number;
  removed: number;
  balancesUpdated: number;
};

function emptyTotals(): SweepTotals {
  return { synced: 0, failed: 0, added: 0, modified: 0, removed: 0, balancesUpdated: 0 };
}

/**
 * Pick the items due for a sync. `householdId` scopes to one household (the HTTP
 * path); omit it to sweep every household's items (the scheduler). `force` takes
 * everything for that scope regardless of staleness or backoff.
 */
export async function findDueItems(opts: {
  householdId?: string;
  force?: boolean;
  now?: Date;
}): Promise<{ id: string; householdId: string }[]> {
  const now = opts.now ?? new Date();
  const select = { id: true, householdId: true } as const;

  if (opts.force) {
    return prisma.plaidItem.findMany({
      where: { ...(opts.householdId ? { householdId: opts.householdId } : {}) },
      select,
    });
  }

  const stale = { lt: new Date(now.getTime() - STALE_MS) };
  const backoff = { lt: new Date(now.getTime() - BACKOFF_MS) };

  return prisma.plaidItem.findMany({
    where: {
      ...(opts.householdId ? { householdId: opts.householdId } : {}),
      OR: [
        // Never tried - always due.
        { lastAttemptAt: null },
        // Healthy enough to run on the normal staleness window.
        { failureCount: { lt: FAILURE_BACKOFF_THRESHOLD }, lastAttemptAt: stale },
        // Repeatedly failing - retry, but only on the slower window.
        { failureCount: { gte: FAILURE_BACKOFF_THRESHOLD }, lastAttemptAt: backoff },
      ],
    },
    select,
  });
}

/**
 * Store why a sync failed and fire the connection alerts. Both the background
 * sweep and the Sync button go through here, so neither can fail quietly.
 */
export async function recordSyncFailure(id: string, householdId: string, e: unknown): Promise<PlaidFailure> {
  const failure = describePlaidError(e);
  try {
    const { failureCount } = await prisma.plaidItem.update({
      where: { id },
      data: {
        error: failure.message,
        errorCode: failure.code,
        failureCount: { increment: 1 },
        lastAttemptAt: new Date(),
      },
      select: { failureCount: true },
    });
    const { runHouseholdRules } = await import("@/lib/notifications/engine");
    await runHouseholdRules(householdId, {
      mode: "event",
      event: {
        kind: "plaid-sync-failed",
        plaidItemId: id,
        reauthRequired: failure.code === "ITEM_LOGIN_REQUIRED",
        failureCount,
        newTransactionIds: [],
      },
    });
  } catch (err) {
    console.error(`Could not record the sync failure for item ${id}:`, err);
  }
  return failure;
}

/**
 * Sync the given items one at a time, best-effort: one item failing doesn't
 * stop the others. A failure records the message and bumps failureCount so
 * findDueItems can back off; syncPlaidItem resets both on success.
 */
export async function syncItems(items: { id: string; householdId: string }[]): Promise<SweepTotals> {
  const totals = emptyTotals();

  for (const { id, householdId } of items) {
    try {
      const r = await syncPlaidItem(id, householdId);
      totals.synced++;
      totals.added += r.added;
      totals.modified += r.modified;
      totals.removed += r.removed;
      totals.balancesUpdated += r.balancesUpdated;
    } catch (e: unknown) {
      totals.failed++;
      console.error(`Plaid sync error for item ${id}:`, e);
      await recordSyncFailure(id, householdId, e);
    }
  }

  return totals;
}

/** Convenience: find the due items for a scope and sync them. */
export async function sweepPlaid(opts: {
  householdId?: string;
  force?: boolean;
  now?: Date;
}): Promise<SweepTotals> {
  return syncItems(await findDueItems(opts));
}

/** Total rows actually touched, for "did anything change?" callers. */
export function changedCount(t: SweepTotals): number {
  return t.added + t.modified + t.removed + t.balancesUpdated;
}
