"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { finishReconciliationAction, undoReconciliationAction } from "@/actions/reconcile";
import { Amount } from "@/components/Amount";
import { useToast } from "@/components/Toast";
import { toggleInSet } from "@/lib/collections";
import { addUTCDays, formatMonthDayYear, isoDay, parseISODay, startOfUTCMonth } from "@/lib/dates";
import { formatUSD, fromCents } from "@/lib/money";
import type { ReconcileViewDTO, ReconciliationDTO } from "@/lib/queries/reconcile";
import { remaining, soleCulprit } from "@/lib/reconcile";
import { useConfirmAction } from "@/lib/useConfirmAction";

function parseBalance(value: string): number | null {
  const s = value.replace(/[$,\s]/g, "");
  return /^-?\d*\.?\d+$/.test(s) ? Number(s) : null;
}

export function ReconcilePanel({ view, today, canEdit }: { view: ReconcileViewDTO; today: string; canEdit: boolean }) {
  const { previous, isAsset } = view;
  const router = useRouter();
  const { toast } = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // Most statements cover last month.
  const lastMonthEnd = addUTCDays(startOfUTCMonth(parseISODay(today)), -1);
  const [startDate, setStartDate] = useState(previous?.startDate ?? isoDay(startOfUTCMonth(lastMonthEnd)));
  const [statementDate, setStatementDate] = useState(
    previous && previous.statementDate >= isoDay(lastMonthEnd) ? today : isoDay(lastMonthEnd),
  );
  const [openingText, setOpeningText] = useState("");
  const [closingText, setClosingText] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());

  const rows = view.open.filter((t) => t.date >= startDate && t.date <= statementDate);
  const checkedRows = rows.filter((t) => checked.has(t.id));
  const opening = previous ? previous.closingBalance : parseBalance(openingText);
  const closing = parseBalance(closingText);
  const ready = opening !== null && closing !== null;
  const difference = ready ? remaining({ opening, closing, isAsset }, checkedRows) : null;
  const culprit = difference === null ? null : soleCulprit(difference, rows, checked, isAsset);
  const allChecked = rows.length > 0 && checkedRows.length === rows.length;
  const balanceWord = isAsset ? "balance" : "balance owed";

  const finish = () =>
    start(async () => {
      if (!ready) return;
      setError(null);
      const res = await finishReconciliationAction({
        accountId: view.accountId,
        startDate,
        statementDate,
        openingBalance: opening,
        closingBalance: closing,
        transactionIds: checkedRows.map((t) => t.id),
      });
      if (!res.ok) return setError(res.error);
      toast({ message: "Statement reconciled." });
      router.refresh();
    });

  const undo = (id: string) =>
    start(async () => {
      setError(null);
      const res = await undoReconciliationAction(id);
      if (res.ok) router.refresh();
      else setError(res.error);
    });

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <section className="card order-2 xl:order-1">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="font-semibold">Transactions</h2>
          {canEdit && rows.length > 0 && (
            <button
              onClick={() => setChecked(allChecked ? new Set() : new Set(rows.map((t) => t.id)))}
              className="btn-ghost h-8 text-xs"
            >
              {allChecked ? "Uncheck all" : "Check all"}
            </button>
          )}
        </div>
        {rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted">
            Nothing left to check between {formatMonthDayYear(startDate)} and {formatMonthDayYear(statementDate)}.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((t) => (
              <li key={t.id}>
                <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-surface2/60">
                  <input
                    type="checkbox"
                    checked={checked.has(t.id)}
                    disabled={!canEdit}
                    onChange={() => setChecked((prev) => toggleInSet(prev, t.id))}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{t.description}</span>
                    <span className="block text-xs text-muted">{formatMonthDayYear(t.date)}</span>
                  </span>
                  <Amount type={t.type} amount={t.amount} className="shrink-0 text-sm font-semibold" />
                </label>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="order-1 space-y-5 xl:sticky xl:top-5 xl:order-2">
        <section className="card space-y-4 p-4">
          <h2 className="font-semibold">Statement</h2>
          {previous ? (
            <p className="text-sm text-muted">
              Picks up from {formatUSD(previous.closingBalance)} on {formatMonthDayYear(previous.statementDate)}.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="rec-start">Starts</label>
                <input id="rec-start" type="date" className="input" value={startDate} max={statementDate}
                  onChange={(e) => e.target.value && setStartDate(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="rec-opening">Starting {balanceWord}</label>
                <input id="rec-opening" inputMode="decimal" className="input" placeholder="0.00" value={openingText}
                  onChange={(e) => setOpeningText(e.target.value)} />
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="rec-end">Ends</label>
              <input id="rec-end" type="date" className="input" value={statementDate}
                onChange={(e) => e.target.value && setStatementDate(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="rec-closing">Ending {balanceWord}</label>
              <input id="rec-closing" inputMode="decimal" className="input" placeholder="0.00" value={closingText}
                onChange={(e) => setClosingText(e.target.value)} />
            </div>
          </div>

          <div className="border-t border-line pt-3" role="status">
            {difference === null ? (
              <p className="text-sm text-muted">Enter the balances from your statement, then check off each line on it.</p>
            ) : difference === 0 ? (
              <p className="flex items-center gap-2 text-sm font-medium">
                <CheckCircle2 size={16} className="text-income" /> It adds up. {checkedRows.length} checked.
              </p>
            ) : (
              <>
                <p className="flex items-baseline justify-between text-sm">
                  <span className="text-muted">Still off by</span>
                  <span className="money text-lg font-semibold">{formatUSD(fromCents(Math.abs(difference)))}</span>
                </p>
                {culprit && (
                  <p className="mt-1 text-xs text-muted">
                    {checked.has(culprit.id) ? "Unchecking" : "Checking"} &ldquo;{culprit.description}&rdquo; from{" "}
                    {formatMonthDayYear(culprit.date)} would settle it. Is it on your statement?
                  </p>
                )}
              </>
            )}
          </div>

          {error && <p role="alert" className="text-sm text-expense">{error}</p>}
          {canEdit ? (
            <button onClick={finish} disabled={pending || difference !== 0} className="btn-primary w-full">
              {pending ? "Saving…" : "Finish"}
            </button>
          ) : (
            <p className="text-sm text-muted">You can look, but finishing a statement needs permission to edit transactions.</p>
          )}
        </section>

        {view.history.length > 0 && (
          <section className="card overflow-hidden">
            <h2 className="border-b border-line px-4 py-3 font-semibold">Done</h2>
            <ul className="divide-y divide-line">
              {view.history.map((s, i) => (
                <HistoryRow key={s.id} statement={s} onUndo={canEdit && i === 0 ? () => undo(s.id) : undefined} pending={pending} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function HistoryRow({
  statement: s,
  onUndo,
  pending,
}: {
  statement: ReconciliationDTO;
  onUndo?: () => void;
  pending: boolean;
}) {
  const confirmUndo = useConfirmAction(() => onUndo?.());
  return (
    <li className="px-4 py-2.5 text-sm">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{formatMonthDayYear(s.statementDate)}</p>
          <p className="text-xs text-muted">
            {formatUSD(s.closingBalance)} · {s.count} transaction{s.count === 1 ? "" : "s"}
          </p>
        </div>
        {onUndo && (
          <button onClick={confirmUndo.trigger} disabled={pending} className="btn-ghost h-8 text-xs">
            {confirmUndo.armed ? "Click to confirm" : "Undo"}
          </button>
        )}
      </div>
      {s.offBy !== 0 && (
        <p className="mt-1 flex items-start gap-1.5 text-xs text-warning">
          <AlertTriangle size={13} className="mt-px shrink-0" />
          Off by {formatUSD(s.offBy)} now. A transaction on it was edited or deleted since.
        </p>
      )}
    </li>
  );
}
