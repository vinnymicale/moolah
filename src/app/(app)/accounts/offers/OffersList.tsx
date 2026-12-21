"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pin, PinOff, EyeOff, Eye, Check } from "lucide-react";
import { EmptyState } from "@/components/ui-bits";
import { EXPIRING_SOON_DAYS } from "@/lib/offers/rank";
import type { CardOfferDTO, CardOffersDTO } from "@/lib/queries/card-offers";
import {
  setOfferHiddenAction,
  setOfferPinnedAction,
  setOfferUsedAction,
} from "@/actions/card-offers";

const WARM_DAYS = 7;

function groupByCard(offers: CardOfferDTO[]): [string, CardOfferDTO[]][] {
  const groups = new Map<string, CardOfferDTO[]>();
  for (const offer of offers) {
    const key = offer.accountName ?? offer.cardLabel;
    const bucket = groups.get(key);
    if (bucket) bucket.push(offer);
    else groups.set(key, [offer]);
  }
  return [...groups].sort((a, b) => a[0].localeCompare(b[0]));
}

function expiryLabel(offer: CardOfferDTO): string {
  if (offer.daysLeft === null) return "No expiry listed";
  if (offer.daysLeft === 0) return "Expires today";
  if (offer.daysLeft === 1) return "1 day left";
  return `${offer.daysLeft} days left`;
}

function OfferRow({
  offer,
  canManage,
  onChange,
}: {
  offer: CardOfferDTO;
  canManage: boolean;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (r.ok) onChange();
  };

  const warm = offer.daysLeft !== null && offer.daysLeft <= WARM_DAYS;
  const soon = offer.daysLeft !== null && offer.daysLeft <= EXPIRING_SOON_DAYS;

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line px-3 py-2.5 text-sm first:border-t-0">
      <span className="min-w-0 flex-1 truncate font-medium">{offer.merchant}</span>
      <span className="money shrink-0 tabular-nums">{offer.value}</span>
      <span
        className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
          warm ? "bg-expense/15 text-expense" : soon ? "bg-surface2 text-text" : "text-muted"
        }`}
      >
        {expiryLabel(offer)}
      </span>
      {offer.matchedTxnCount > 0 && (
        <span className="shrink-0 text-xs text-muted">
          {offer.matchedTxnCount} visit{offer.matchedTxnCount === 1 ? "" : "s"}
        </span>
      )}
      {canManage && (
        <span className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="btn-ghost h-7 w-7 p-0!"
            disabled={busy}
            aria-label={offer.pinned ? `Unpin ${offer.merchant}` : `Pin ${offer.merchant}`}
            onClick={() => act(() => setOfferPinnedAction(offer.id, !offer.pinned))}
          >
            {offer.pinned ? <PinOff size={14} /> : <Pin size={14} />}
          </button>
          <button
            type="button"
            className="btn-ghost h-7 w-7 p-0!"
            disabled={busy}
            aria-label={offer.hidden ? `Unhide ${offer.merchant}` : `Hide ${offer.merchant}`}
            onClick={() => act(() => setOfferHiddenAction(offer.id, !offer.hidden))}
          >
            {offer.hidden ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
          <button
            type="button"
            className="btn-ghost h-7 w-7 p-0!"
            disabled={busy}
            aria-label={`Mark ${offer.merchant} used`}
            onClick={() => act(() => setOfferUsedAction(offer.id, true))}
          >
            <Check size={14} />
          </button>
        </span>
      )}
    </li>
  );
}

function CardGroup({
  card,
  offers,
  canManage,
  onChange,
}: {
  card: string;
  offers: CardOfferDTO[];
  canManage: boolean;
  onChange: () => void;
}) {
  return (
    <section className="card overflow-hidden">
      <h3 className="border-b border-line px-3 py-2 font-display text-sm font-semibold">{card}</h3>
      <ul>
        {offers.map((offer) => (
          <OfferRow key={offer.id} offer={offer} canManage={canManage} onChange={onChange} />
        ))}
      </ul>
    </section>
  );
}

export function OffersList({ offers, canManage }: { offers: CardOffersDTO; canManage: boolean }) {
  const router = useRouter();
  const onChange = () => router.refresh();

  if (offers.relevant.length === 0 && offers.other.length === 0 && offers.hidden.length === 0) {
    return (
      <EmptyState
        title="No card offers yet"
        description="Run the bookmarklet on your Chase offers page, then paste the result here to see which ones are worth activating."
      />
    );
  }

  return (
    <div>
      {offers.relevant.length === 0 ? (
        <p className="mb-5 text-sm text-muted">
          Nothing scored high enough to call out. Your other offers are below.
        </p>
      ) : (
        <div className="card-columns">
          {groupByCard(offers.relevant).map(([card, rows]) => (
            <CardGroup key={card} card={card} offers={rows} canManage={canManage} onChange={onChange} />
          ))}
        </div>
      )}

      {offers.other.length > 0 && (
        <details className="card mb-5 px-3 py-2">
          <summary className="cursor-pointer text-sm text-muted">
            {offers.other.length} more offer{offers.other.length === 1 ? "" : "s"}
          </summary>
          <div className="card-columns mt-3 -mb-2">
            {groupByCard(offers.other).map(([card, rows]) => (
              <CardGroup key={card} card={card} offers={rows} canManage={canManage} onChange={onChange} />
            ))}
          </div>
        </details>
      )}

      {offers.hidden.length > 0 && (
        <details className="card mb-5 px-3 py-2">
          <summary className="cursor-pointer text-sm text-muted">
            {offers.hidden.length} hidden
          </summary>
          <div className="card-columns mt-3 -mb-2">
            {groupByCard(offers.hidden).map(([card, rows]) => (
              <CardGroup key={card} card={card} offers={rows} canManage={canManage} onChange={onChange} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
