"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createContributionAction, deleteContributionAction } from "@/actions/retirement";
import ConfirmDeleteButton from "@/components/ConfirmDeleteButton";
import { formatUSD } from "@/lib/money";
import type { RetirementAccountDTO, ContributionDTO } from "@/lib/queries/retirement";
import type { ContributionSource } from "@/generated/prisma/enums";
import { joinWithAnd } from "./answer-copy";

const SOURCE_OPTIONS: { value: ContributionSource; label: string }[] = [
  { value: "EMPLOYEE_PRETAX", label: "Pre-tax" },
  { value: "EMPLOYEE_ROTH", label: "Roth" },
  { value: "EMPLOYER_MATCH", label: "Employer match" },
  { value: "AFTER_TAX", label: "After-tax" },
  { value: "ROLLOVER", label: "Rollover" },
];

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

// The IRA filing-deadline window. April 15 is the usual deadline; it slides for
// weekends and holidays, so this is only the cutoff for offering the choice, not
// an enforced deadline.
function priorYearWindow(dateISO: string): { year: number; priorYear: number } | null {
  const [y, m, d] = dateISO.split("-").map(Number);
  if (!y || !m || !d) return null;
  if (m > 4 || (m === 4 && d > 15)) return null;
  return { year: y, priorYear: y - 1 };
}

// Visually hidden label so the compact grid layout doesn't grow, but screen
// readers still get a real accessible name for each control.
function HiddenLabel({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </label>
  );
}

export function ContributionLog({
  accounts,
  recentContributions,
  currentMonthlyContribution,
  people,
  taxYear,
  canManage,
}: {
  accounts: RetirementAccountDTO[];
  recentContributions: ContributionDTO[];
  currentMonthlyContribution: number;
  people: { name: string; limits: { usesYtdOverride: boolean } }[];
  taxYear: number;
  canManage: boolean;
}) {
  const router = useRouter();
  const withTotals = joinWithAnd(people.filter((p) => p.limits.usesYtdOverride).map((p) => p.name));
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [date, setDate] = useState(todayISO());
  const [amount, setAmount] = useState("");
  const [source, setSource] = useState<ContributionSource>("EMPLOYEE_PRETAX");
  const [applyToPriorYear, setApplyToPriorYear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only IRA deposits dated before the filing deadline can be backdated, so the
  // choice is offered only when it's actually available.
  const isIra = accounts.find((a) => a.id === accountId)?.isIra ?? false;
  const backdateWindow = priorYearWindow(date);
  const canBackdate = isIra && backdateWindow !== null && source !== "ROLLOVER";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!accountId || !amount) return;
    setBusy(true);
    setError(null);
    const r = await createContributionAction({
      financialAccountId: accountId,
      date,
      amount,
      source,
      taxYear: canBackdate && applyToPriorYear ? backdateWindow.priorYear : null,
    });
    if (!r.ok) {
      setError(r.error);
      setBusy(false);
      return;
    }
    setAmount("");
    setApplyToPriorYear(false);
    setBusy(false);
    router.refresh();
  }

  async function remove(id: string) {
    setError(null);
    const r = await deleteContributionAction(id);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    router.refresh();
  }

  return (
    <div className="card mb-5 p-4">
      <h2 className="mb-3 text-sm font-semibold">Contributions counting toward {taxYear}</h2>

      {withTotals && (
        <p className="mb-3 text-sm text-muted">
          {people.length > 1
            ? `The ${taxYear} contribution limits for ${withTotals} come from the YTD totals entered above, so entries here for ${withTotals} don't count toward them.`
            : `Your ${taxYear} contribution limits come from the YTD totals you entered above, so entries here don't count toward them.`}
        </p>
      )}

      {currentMonthlyContribution === 0 && (
        <p className="mb-3 text-sm text-muted">
          No contribution schedule yet. Projections assume you add nothing from here.
        </p>
      )}

      {canManage && (
        <form onSubmit={submit} className="mb-4 grid gap-2 sm:grid-cols-5">
          <HiddenLabel label="Account" className="block sm:col-span-2">
            <select
              className="input w-full"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </HiddenLabel>
          <HiddenLabel label="Date" className="block">
            <input
              type="date"
              className="input w-full"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </HiddenLabel>
          <HiddenLabel label="Amount" className="block">
            <input
              type="text"
              inputMode="decimal"
              className="input w-full"
              placeholder="Amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </HiddenLabel>
          <HiddenLabel label="Source" className="block">
            <select
              className="input w-full"
              value={source}
              onChange={(e) => setSource(e.target.value as ContributionSource)}
            >
              {SOURCE_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </HiddenLabel>
          {canBackdate && (
            <label className="flex items-start gap-2 text-xs text-muted sm:col-span-5">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={applyToPriorYear}
                onChange={(e) => setApplyToPriorYear(e.target.checked)}
              />
              <span>
                Count this toward my {backdateWindow.priorYear} IRA limit. You can contribute for{" "}
                {backdateWindow.priorYear} until the tax filing deadline in April {backdateWindow.year}.
              </span>
            </label>
          )}
          <button type="submit" className="btn-primary sm:col-span-5" disabled={busy || !accountId}>
            {busy ? "Adding..." : "Add contribution"}
          </button>
        </form>
      )}

      {error && <p className="mb-3 text-sm text-expense">{error}</p>}

      {recentContributions.length === 0 ? (
        <p className="text-sm text-muted">Nothing to show for {taxYear}.</p>
      ) : (
        <ul className="space-y-2">
          {recentContributions.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">{c.accountName}</p>
                <p className="text-xs text-muted">
                  {c.date} - {SOURCE_OPTIONS.find((s) => s.value === c.source)?.label ?? c.source}
                  {c.taxYear ? ` - counts toward ${c.taxYear}` : ""}
                  {c.note ? ` - ${c.note}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="money font-medium">{formatUSD(c.amount)}</span>
                {canManage && (
                  <ConfirmDeleteButton
                    onConfirm={() => remove(c.id)}
                    label={`contribution to ${c.accountName}`}
                    size="sm"
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
