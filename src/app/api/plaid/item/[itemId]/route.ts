// DELETE - disconnect a bank. Calls Plaid item/remove and cleans up local rows.
// Associated FinancialAccounts and their transactions are left intact so
// historical data is preserved; only the Plaid link is removed. If Plaid can't
// be told, the connection stays unless the caller passes ?force=1.

import { NextRequest, NextResponse } from "next/server";
import { householdForRoute } from "@/lib/household";
import { prisma } from "@/lib/prisma";
import { getPlaidClient } from "@/lib/plaid";
import { decryptSecret } from "@/lib/crypto";
import { describePlaidError } from "@/lib/plaid-errors";

const ALREADY_GONE = new Set(["ITEM_NOT_FOUND", "INVALID_ACCESS_TOKEN"]);

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ itemId: string }> },
) {
  const { ctx, response } = await householdForRoute("MANAGE_ACCOUNTS");
  if (response) return response;

  const { itemId } = await params;
  const item = await prisma.plaidItem.findFirst({ where: { id: itemId, householdId: ctx.householdId } });
  if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });

  try {
    // Tell Plaid to revoke the access token.
    const plaidClient = await getPlaidClient(ctx.householdId);
    await plaidClient.itemRemove({ access_token: decryptSecret(item.accessToken) });
  } catch (e) {
    const { code, message } = describePlaidError(e, "Couldn't reach Plaid to remove this connection.");
    // Plaid keeps access to the bank (and may keep billing) until it removes
    // the item, so dropping our copy silently would hide that.
    const force = req.nextUrl.searchParams.get("force") === "1";
    if (!force && !ALREADY_GONE.has(code ?? "")) {
      console.error(`Plaid item/remove failed for item ${item.id}:`, e);
      return NextResponse.json({ error: message, canForce: true }, { status: 502 });
    }
  }

  // Remove the PlaidItem (cascades to PlaidLinkedAccount via FK).
  // The FinancialAccount and all transactions are intentionally kept.
  await prisma.plaidItem.delete({ where: { id: item.id } });

  return NextResponse.json({ ok: true });
}
