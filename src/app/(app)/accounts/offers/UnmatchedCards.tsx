"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { assignOfferCardAction } from "@/actions/card-offers";

type Account = { id: string; name: string };

function CardRow({ card, accounts }: { card: string; accounts: Account[] }) {
  const router = useRouter();
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const assign = async () => {
    setBusy(true);
    setError(null);
    const r = await assignOfferCardAction(card, accountId);
    setBusy(false);
    if (!r.ok) setError(r.error);
    else router.refresh();
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 truncate">{card}</span>
      <select
        className="input w-auto"
        value={accountId}
        onChange={(e) => setAccountId(e.target.value)}
        disabled={busy}
        aria-label={`Account for ${card}`}
      >
        <option value="">Pick an account</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn btn-ghost"
        onClick={assign}
        disabled={busy || accountId === ""}
      >
        Assign
      </button>
      {error && <p className="w-full text-sm text-expense">{error}</p>}
    </div>
  );
}

export function UnmatchedCards({ cards, accounts }: { cards: string[]; accounts: Account[] }) {
  if (cards.length === 0 || accounts.length === 0) return null;

  return (
    <section className="card mb-4 space-y-2 p-3">
      <h3 className="font-display text-sm font-semibold">Cards we could not match</h3>
      <p className="text-sm text-muted">
        Relevance scoring needs to know which account a card belongs to. Pick one for each.
      </p>
      {cards.map((card) => (
        <CardRow key={card} card={card} accounts={accounts} />
      ))}
    </section>
  );
}
