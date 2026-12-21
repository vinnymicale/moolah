import { NextRequest, NextResponse } from "next/server";
import { householdForRoute } from "@/lib/household";
import { prisma } from "@/lib/prisma";
import { syncPlaidItem } from "@/lib/plaid-sync";
import { recordSyncFailure } from "@/lib/plaid-sweep";
import { syncPlaidAccounts } from "@/lib/plaid-accounts";
import { getPlaidClient } from "@/lib/plaid";
import { decryptSecret } from "@/lib/crypto";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ itemId: string }> },
) {
  const { ctx, response } = await householdForRoute("RUN_SYNC");
  if (response) return response;

  const { itemId } = await params;

  // Ensure the item belongs to this household.
  const item = await prisma.plaidItem.findFirst({ where: { id: itemId, householdId: ctx.householdId } });
  if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });

  try {
    // Reconcile the account list first. syncPlaidItem only ever updates accounts
    // it already knows about, so on its own a reconnect can never surface an
    // account the user just authorized at the bank.
    const accounts = await syncPlaidAccounts({
      plaidClient: await getPlaidClient(ctx.householdId),
      accessToken: decryptSecret(item.accessToken),
      plaidItemRowId: item.id,
      householdId: ctx.householdId,
      institutionName: item.institutionName,
    });

    const result = await syncPlaidItem(itemId, ctx.householdId);
    return NextResponse.json({ ok: true, ...result, accounts });
  } catch (e: unknown) {
    console.error("Plaid sync error:", e);
    const { message } = await recordSyncFailure(itemId, ctx.householdId, e);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
