import { requirePageCapability } from "@/lib/household";
import { getCardOffers } from "@/lib/queries/card-offers";
import { getAccounts } from "@/lib/queries/accounts";
import { DEMO_CARD_OFFERS, DEMO_ACCOUNTS } from "@/lib/demo-data";
import { PageHeader } from "@/components/ui-bits";
import { AccountsTabs } from "../AccountsTabs";
import { OffersList } from "./OffersList";
import { OfferImportModal } from "./OfferImportModal";
import { UnmatchedCards } from "./UnmatchedCards";
import type { CardOffersDTO } from "@/lib/queries/card-offers";

const DEMO_MODE = process.env.DEMO_MODE === "true";

type CardAccount = { id: string; name: string };

export default async function OffersPage() {
  let offers: CardOffersDTO;
  let accounts: CardAccount[];
  let canManage: boolean;

  if (DEMO_MODE) {
    offers = DEMO_CARD_OFFERS;
    accounts = DEMO_ACCOUNTS.filter((a) => a.type === "CREDIT_CARD").map((a) => ({ id: a.id, name: a.name }));
    canManage = true;
  } else {
    const { householdId, can } = await requirePageCapability("VIEW_OFFERS");
    offers = await getCardOffers(householdId);
    accounts = (await getAccounts(householdId))
      .filter((a) => a.type === "CREDIT_CARD")
      .map((a) => ({ id: a.id, name: a.name }));
    canManage = can("MANAGE_OFFERS");
  }

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Accounts & Net Worth"
        subtitle="Card offers worth activating, ranked by where you actually spend."
        action={canManage ? <OfferImportModal /> : undefined}
      />
      <AccountsTabs active="offers" />
      {canManage && <UnmatchedCards cards={offers.unmatchedCards} accounts={accounts} />}
      <OffersList offers={offers} canManage={canManage} />
    </div>
  );
}
