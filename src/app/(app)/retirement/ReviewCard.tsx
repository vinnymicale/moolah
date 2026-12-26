"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { confirmReviewAction } from "@/actions/retirement-people";
import { formatUSDWhole } from "@/lib/money";
import type { RetirementPlanView } from "@/lib/queries/retirement-plan";
import { KIND_LABELS } from "@/lib/retirement-plan/account-kinds";
import { FILING_STATUS_LABELS } from "./PlanSettingsCard";
import { SummaryItem } from "./SettingsFields";

const SPENDING_SOURCES = {
  transactions:
    "Yearly spending came from your transactions. Loan payments found in your transactions are included. If you add a loan as a cost with an end date, take it out of yearly spending.",
  salary: "Yearly spending came from your salary and the share of it you planned to replace.",
};

/** Shown once after an old plan is converted, until someone who can edit it confirms the values. */
export function ReviewCard({
  view: { people, accounts, settings, spendingSource },
  canManage,
}: {
  view: Pick<RetirementPlanView, "people" | "accounts" | "settings" | "spendingSource">;
  canManage: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const r = await confirmReviewAction();
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    router.refresh();
  }

  const included = accounts.filter((a) => a.included);
  const several = people.length > 1;

  return (
    <section aria-labelledby="review-heading" className="card mb-5 p-4">
      <h2 id="review-heading" className="text-sm font-semibold">
        Check your updated plan
      </h2>
      <p className="mt-1 text-sm text-muted">
        This page now works out when you can retire in a new way, so the answer may have changed. Your old plan was
        carried over, and the rest was filled in with estimates.
      </p>

      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <SummaryItem
          label="Yearly spending"
          value={settings?.annualSpending ? formatUSDWhole(settings.annualSpending) : "Not set"}
        />
        {settings && <SummaryItem label="Tax allowance" value={`${settings.taxAllowancePercent}%`} />}
        {settings && <SummaryItem label="Filing status" value={FILING_STATUS_LABELS[settings.filingStatus]} />}
      </dl>
      {spendingSource && <p className="mt-2 text-xs text-muted">{SPENDING_SOURCES[spendingSource]}</p>}

      {people.map((p) => (
        <div key={p.id} className="mt-4">
          <h3 className="mb-2 text-sm font-medium">{p.name}</h3>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <SummaryItem label="Social Security" value={`${formatUSDWhole(p.ssMonthlyAtFra)}/mo`} />
            <SummaryItem label="Claims at" value={String(p.claimAge)} />
            <SummaryItem label="Healthcare before 65" value={`${formatUSDWhole(p.healthcarePre65)}/yr`} />
            <SummaryItem label="Healthcare from 65" value={`${formatUSDWhole(p.healthcareFrom65)}/yr`} />
          </dl>
        </div>
      ))}

      {included.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-medium">Accounts</h3>
          <ul className="space-y-1 text-sm">
            {included.map((a) => {
              const owner = people.find((p) => p.id === a.ownerId)?.name;
              return (
                <li key={a.id}>
                  {a.name}{" "}
                  <span className="text-muted">
                    - {KIND_LABELS[a.kind]}, {owner ?? (a.needsOwner ? "no owner yet" : "joint")}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm text-expense">
          {error}
        </p>
      )}
      {canManage && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={busy} onClick={confirm}>
            {busy ? "Saving..." : "Looks right"}
          </button>
          {!several && (
            <Link href="/retirement?tab=details#people" className="btn-ghost">
              Add your partner
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
