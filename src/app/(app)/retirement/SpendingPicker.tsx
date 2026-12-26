"use client";

import { useId, useRef, useState } from "react";
import { formatUSDWhole } from "@/lib/money";
import { mayHoldLoan, TOTAL_STEP, totalFor, type SpendingLine, type SpendingSuggestion } from "@/lib/retirement-plan/spending";

/** Works out yearly spending from past transactions. Only hands the total back, never saves it. */
export function SpendingPicker({
  suggestion,
  onUse,
}: {
  suggestion: SpendingSuggestion;
  onUse: (amount: number) => void;
}) {
  const { lines, months } = suggestion;
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [ticked, setTicked] = useState(() => new Set(lines.filter((l) => l.included).map((l) => l.key)));

  const total = totalFor(lines, ticked);
  // Grouped by why a line started where it did, so ticking one doesn't move it.
  const counted = lines.filter((l) => l.reason === null);
  const maybeLoan = counted.find(mayHoldLoan);
  const loans = lines.filter((l) => l.reason === "loan");
  const elsewhere = lines.filter((l) => l.reason !== null && l.reason !== "one-off" && l.reason !== "loan");
  const oneOffs = lines.filter((l) => l.reason === "one-off");

  function toggle(key: string) {
    setTicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  return (
    <div className="space-y-2">
      <button
        ref={toggleRef}
        type="button"
        className="btn-ghost text-xs"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
      >
        Suggest from my transactions
      </button>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label="Spending from my transactions"
          className="space-y-4 rounded-lg border border-line p-3"
        >
          <p className="text-xs text-muted">
            Yearly amounts, based on {months} months of transactions. Tick what you expect to keep paying in
            retirement.
          </p>
          <LineGroup
            title="Counted"
            note={
              maybeLoan && `If ${maybeLoan.label} includes a loan you add as a cost with an end date, untick it here.`
            }
            lines={counted}
            ticked={ticked}
            onToggle={toggle}
          />
          <LineGroup
            title="Loan payments"
            note="Left out at first. Tick them here or add each loan as a cost with an end date, not both."
            lines={loans}
            ticked={ticked}
            onToggle={toggle}
          />
          <LineGroup
            title="Left out because the plan counts it elsewhere"
            lines={elsewhere}
            ticked={ticked}
            onToggle={toggle}
          />
          <LineGroup title="Large one-off purchases" lines={oneOffs} ticked={ticked} onToggle={toggle} />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <div>
              <p className="text-sm" role="status">
                Total: <span className="money font-medium">{formatUSDWhole(total)}</span> a year
              </p>
              <p className="text-xs text-muted">Rounded to the nearest {formatUSDWhole(TOTAL_STEP)}.</p>
            </div>
            <button
              type="button"
              className="btn-primary text-xs"
              disabled={total === 0}
              onClick={() => {
                onUse(total);
                setOpen(false);
                toggleRef.current?.focus();
              }}
            >
              Use this
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function LineGroup({
  title,
  note,
  lines,
  ticked,
  onToggle,
}: {
  title: string;
  note?: string;
  lines: SpendingLine[];
  ticked: Set<string>;
  onToggle: (key: string) => void;
}) {
  if (lines.length === 0) return null;
  return (
    <fieldset>
      <legend className="text-xs font-semibold text-muted">{title}</legend>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
      <ul className="mt-2 space-y-1.5">
        {lines.map((l) => (
          <li key={l.key}>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={ticked.has(l.key)}
                onChange={() => onToggle(l.key)}
              />
              <span className="min-w-0 flex-1 wrap-break-word">{l.label}</span>
              <span className="money">{formatUSDWhole(l.annual)}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
