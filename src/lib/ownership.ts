// A foreign key only proves a row exists, not whose it is. Anything taking an id
// from the browser checks it here before saving it.

import { prisma } from "@/lib/prisma";
import { UserError } from "@/lib/action-result";
import type { TxnType } from "@/generated/prisma/enums";

interface References {
  accountId?: string | null;
  categoryId?: string | null;
  /** When given, the category must be of this kind. */
  type?: TxnType;
  transactionId?: string | null;
}

export async function assertOwned(householdId: string, refs: References): Promise<void> {
  const { accountId, categoryId, type, transactionId } = refs;
  if (accountId && !(await prisma.financialAccount.findFirst({ where: { id: accountId, householdId } }))) {
    throw new UserError("Account not found");
  }
  if (
    categoryId &&
    !(await prisma.category.findFirst({ where: { id: categoryId, householdId, ...(type ? { kind: type } : {}) } }))
  ) {
    throw new UserError("Category not found");
  }
  if (transactionId && !(await prisma.transaction.findFirst({ where: { id: transactionId, householdId } }))) {
    throw new UserError("Transaction not found");
  }
}
