import { NextRequest, NextResponse } from "next/server";
import { householdForRoute } from "@/lib/household";
import { prisma } from "@/lib/prisma";
import { getPlaidClient, PLAID_PRODUCTS, PLAID_COUNTRY_CODES } from "@/lib/plaid";
import { decryptSecret } from "@/lib/crypto";
import { describePlaidError } from "@/lib/plaid-errors";

export async function POST(req: NextRequest) {
  const { ctx, response } = await householdForRoute("MANAGE_ACCOUNTS");
  if (response) return response;

  // Optional: reconnect an existing item in Plaid update mode.
  const body = await req.json().catch(() => ({})) as { itemId?: string; accountSelection?: boolean };

  try {
    const plaidClient = await getPlaidClient(ctx.householdId);
    let linkTokenParams: Parameters<typeof plaidClient.linkTokenCreate>[0];

    if (body.itemId) {
      // Update mode - re-authenticate an existing connection without creating a new item.
      const item = await prisma.plaidItem.findFirst({
        where: { id: body.itemId, householdId: ctx.householdId },
      });
      if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });

      linkTokenParams = {
        user: { client_user_id: ctx.householdId },
        client_name: "Moolah",
        country_codes: PLAID_COUNTRY_CODES,
        language: "en",
        access_token: decryptSecret(item.accessToken),
        // Account Select re-opens the institution's account picker with the
        // current selections checked, which is the only way to authorize an
        // account that was left out when the bank was first linked. Most OAuth
        // institutions force it on regardless; the flag covers the rest.
        ...(body.accountSelection ? { update: { account_selection_enabled: true } } : {}),
      };
    } else {
      // Fresh link - connect a new bank.
      linkTokenParams = {
        user: { client_user_id: ctx.householdId },
        client_name: "Moolah",
        products: PLAID_PRODUCTS,
        country_codes: PLAID_COUNTRY_CODES,
        language: "en",
      };
    }

    const response = await plaidClient.linkTokenCreate(linkTokenParams);
    return NextResponse.json({ link_token: response.data.link_token });
  } catch (e: unknown) {
    console.error("Plaid link-token error:", e);
    const { message } = describePlaidError(e, "Couldn't start the bank connection. Check your Plaid keys in Settings.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
