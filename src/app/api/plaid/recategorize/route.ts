import { NextResponse } from "next/server";
import { householdForRoute } from "@/lib/household";
import { categoriesByName } from "@/lib/category-names";
import { prisma } from "@/lib/prisma";
import { plaidCategoryToName } from "@/lib/plaid-sync";

// POST /api/plaid/recategorize
// Re-applies the Plaid→category mapping to every uncategorized Plaid
// transaction using the stored plaidPrimaryCategory / plaidDetailedCategory
// fields. No Plaid API call is needed.
export async function POST() {
  const { ctx, response } = await householdForRoute("EDIT_TRANSACTIONS");
  if (response) return response;
  const { householdId } = ctx;

  const categories = await prisma.category.findMany({ where: { householdId } });
  const catByName = categoriesByName(categories);

  // All uncategorized transactions that have Plaid category data stored.
  const uncategorized = await prisma.transaction.findMany({
    where: {
      householdId,
      deletedAt: null,
      categoryId: null,
      splits: { none: {} },
      plaidPrimaryCategory: { not: null },
    },
    select: { id: true, plaidPrimaryCategory: true, plaidDetailedCategory: true },
  });

  let fixed = 0;
  for (const txn of uncategorized) {
    const catName = plaidCategoryToName(txn.plaidPrimaryCategory!, txn.plaidDetailedCategory ?? undefined);
    const category = catName ? catByName.get(catName.toLowerCase()) : null;
    if (!category) continue;

    await prisma.transaction.update({ where: { id: txn.id }, data: { categoryId: category.id } });
    fixed++;
  }

  return NextResponse.json({ ok: true, fixed, visited: uncategorized.length });
}
