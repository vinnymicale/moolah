// The arithmetic of checking an account against a bank statement. Works in cents.
// Balances are as the app stores them: what is held, or for a debt what is owed.

import { toCents } from "@/lib/money";

export interface ReconcileTxn {
  id: string;
  type: "INCOME" | "EXPENSE";
  amount: number;
}

/** How far a transaction moves the account's balance. */
export function balanceEffect(t: ReconcileTxn, isAsset: boolean): number {
  const moneyIn = t.type === "INCOME" ? toCents(t.amount) : -toCents(t.amount);
  return isAsset ? moneyIn : -moneyIn;
}

/** What the checked transactions leave unexplained. Zero means it's reconciled. */
export function remaining(
  statement: { opening: number; closing: number; isAsset: boolean },
  checked: ReconcileTxn[],
): number {
  const moved = checked.reduce((sum, t) => sum + balanceEffect(t, statement.isAsset), 0);
  return toCents(statement.closing) - toCents(statement.opening) - moved;
}

/** The transaction whose checkbox alone would settle the difference, if just one would. */
export function soleCulprit<T extends ReconcileTxn>(
  difference: number,
  txns: T[],
  checkedIds: Set<string>,
  isAsset: boolean,
): T | null {
  if (difference === 0) return null;
  const candidates = txns.filter((t) => {
    const effect = balanceEffect(t, isAsset);
    return (checkedIds.has(t.id) ? -effect : effect) === difference;
  });
  return candidates.length === 1 ? candidates[0] : null;
}
