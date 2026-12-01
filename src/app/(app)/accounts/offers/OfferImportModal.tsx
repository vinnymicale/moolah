"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/Modal";
import { importCardOffersAction, type ImportSummary } from "@/actions/card-offers";

function summaryLine(summary: ImportSummary, cards: number): string {
  const parts = [
    `${summary.imported + summary.updated} offers across ${cards} card${cards === 1 ? "" : "s"}`,
    `${summary.imported} new`,
  ];
  if (summary.expired > 0) parts.push(`${summary.expired} retired`);
  return parts.join(", ");
}

export function OfferImportModal() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [json, setJson] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [cards, setCards] = useState(0);

  const close = () => {
    setJson("");
    setError(null);
    setSummary(null);
    setOpen(false);
  };

  const countCards = (raw: string): number => {
    try {
      const parsed = JSON.parse(raw) as { offers?: { card?: string }[] };
      return new Set((parsed.offers ?? []).map((o) => o.card)).size;
    } catch {
      return 0;
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const cardCount = countCards(json);
    const r = await importCardOffersAction(json);
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setCards(cardCount);
    setSummary(r.data);
    setJson("");
    router.refresh();
  };

  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
        Import offers
      </button>
      <Modal open={open} onClose={close} title="Import card offers">
        <form onSubmit={submit} className="space-y-3">
          <p className="text-sm text-muted">
            Open your Chase offers page, run the bookmarklet, then paste what it copied here.
          </p>
          <div>
            <label className="label" htmlFor="offer-json">
              Bookmarklet output
            </label>
            <textarea
              id="offer-json"
              className="input font-mono text-xs"
              rows={8}
              value={json}
              onChange={(e) => setJson(e.target.value)}
              placeholder='{"offers":[...]}'
              disabled={busy}
            />
          </div>
          {error && <p className="text-sm text-expense">{error}</p>}
          {summary && (
            <div className="rounded-xl bg-surface2 p-3 text-sm">
              <p>{summaryLine(summary, cards)}</p>
              {summary.unmatchedCards.length > 0 && (
                <p className="mt-1 text-muted">
                  No account matched: {summary.unmatchedCards.join(", ")}
                </p>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={close} disabled={busy}>
              {summary ? "Done" : "Cancel"}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || json.trim() === ""}>
              {busy ? "Importing..." : "Import"}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
