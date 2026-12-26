"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { savePlanSettingsAction } from "@/actions/retirement-people";
import type { FilingStatus } from "@/generated/prisma/enums";
import { formatUSDWhole } from "@/lib/money";
import type { PlanSettingsDTO } from "@/lib/queries/retirement-plan";
import type { SpendingSuggestion } from "@/lib/retirement-plan/spending";
import { SS_CUT_PRESET } from "@/lib/retirement-plan/types";
import { useCardForms, useRequest } from "./card-forms";
import { CheckboxField, Field, FormButtons, InputField, SummaryItem } from "./SettingsFields";
import { SpendingPicker } from "./SpendingPicker";

export const FILING_STATUS_LABELS: Record<FilingStatus, string> = {
  SINGLE: "Single",
  MARRIED_JOINT: "Married, filing jointly",
  MARRIED_SEPARATE: "Married, filing separately",
  HEAD_OF_HOUSEHOLD: "Head of household",
};

const FORM = "settings";

export function PlanSettingsCard({
  settings,
  spendingSuggestion,
  canManage,
}: {
  settings: PlanSettingsDTO;
  /** Null without enough history, or without permission to see transactions. */
  spendingSuggestion: SpendingSuggestion | null;
  canManage: boolean;
}) {
  const { cardRef, isOpen, openForm, closeForm } = useCardForms();
  const editing = isOpen(FORM);

  return (
    <div id="plan-settings" ref={cardRef} className="card mb-5 scroll-mt-20 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Plan settings</h2>
        {canManage && !editing && (
          <button
            type="button"
            className="btn-ghost text-xs"
            aria-label="Edit plan settings"
            data-opens={FORM}
            onClick={() => openForm(FORM)}
          >
            Edit
          </button>
        )}
      </div>
      {editing ? (
        <div data-form={FORM}>
          <SettingsForm
            settings={settings}
            spendingSuggestion={spendingSuggestion}
            onDone={() => closeForm(FORM)}
          />
        </div>
      ) : (
        <SettingsSummary settings={settings} />
      )}
    </div>
  );
}

function SettingsSummary({ settings: s }: { settings: PlanSettingsDTO }) {
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      <SummaryItem
        label="Yearly spending"
        value={s.annualSpending ? formatUSDWhole(s.annualSpending) : "Not set"}
      />
      <SummaryItem label="Spending if one of you dies" value={`${s.survivorSpendingPercent}%`} />
      <SummaryItem label="Tax allowance" value={`${s.taxAllowancePercent}%`} />
      <SummaryItem label="Expected return" value={`${s.expectedReturn}%`} />
      <SummaryItem label="Inflation" value={`${s.inflationRate}%`} />
      <SummaryItem label="Volatility" value={`${s.volatility}%`} />
      <SummaryItem label="Healthcare growth" value={`${s.healthcareGrowth}% above inflation`} />
      <SummaryItem label="Plan to age" value={String(s.planToAge)} />
      <SummaryItem label="Filing status" value={FILING_STATUS_LABELS[s.filingStatus]} />
      <SummaryItem label="Covered by a working partner" value={s.partnerCoverage ? "Yes" : "No"} />
      <SummaryItem
        label="Social Security cut"
        value={s.ssCutPercent > 0 ? `${s.ssCutPercent}% from ${s.ssCutStartYear}` : "Off"}
      />
    </dl>
  );
}

/** The preset year, or this year once that has passed: a cut can't start in the past. */
const presetCutYear = () => Math.max(SS_CUT_PRESET.startYear, new Date().getUTCFullYear());

function SettingsForm({
  settings,
  spendingSuggestion,
  onDone,
}: {
  settings: PlanSettingsDTO;
  spendingSuggestion: SpendingSuggestion | null;
  onDone: () => void;
}) {
  const router = useRouter();
  const [cutOn, setCutOn] = useState(settings.ssCutPercent > 0);
  const [draft, setDraft] = useState({
    annualSpending: settings.annualSpending ? String(settings.annualSpending) : "",
    survivorSpendingPercent: String(settings.survivorSpendingPercent),
    taxAllowancePercent: String(settings.taxAllowancePercent),
    expectedReturn: String(settings.expectedReturn),
    inflationRate: String(settings.inflationRate),
    volatility: String(settings.volatility),
    healthcareGrowth: String(settings.healthcareGrowth),
    planToAge: String(settings.planToAge),
    filingStatus: settings.filingStatus,
    partnerCoverage: settings.partnerCoverage,
    ssCutPercent: String(settings.ssCutPercent),
    ssCutStartYear: String(settings.ssCutStartYear),
  });
  const { busy, error, send } = useRequest();

  const change =
    <K extends keyof typeof draft>(key: K) =>
    (value: (typeof draft)[K]) =>
      setDraft((prev) => ({ ...prev, [key]: value }));

  function toggleCut(on: boolean) {
    setCutOn(on);
    if (on) {
      setDraft((prev) => ({
        ...prev,
        ssCutPercent: String(SS_CUT_PRESET.percent),
        ssCutStartYear: String(presetCutYear()),
      }));
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    // Scenarios that only set a percentage take their year from here, so keep it while the cut is off.
    const cut = cutOn ? {} : { ssCutPercent: 0, ssCutStartYear: settings.ssCutStartYear };
    await send(
      () => savePlanSettingsAction({ ...draft, ...cut }),
      () => {
        onDone();
        router.refresh();
      },
    );
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <InputField
          type="money"
          label="Yearly spending in retirement"
          hint="In today's dollars. Leave out healthcare and tax, which the plan adds."
          value={draft.annualSpending}
          onChange={change("annualSpending")}
        />
        {spendingSuggestion && (
          <div className="sm:col-span-2">
            <SpendingPicker
              suggestion={spendingSuggestion}
              onUse={(amount) => change("annualSpending")(String(amount))}
            />
          </div>
        )}
        <InputField
          type="number"
          label="Spending if one of you dies (%)"
          hint="The share of yearly spending the other person would still need."
          value={draft.survivorSpendingPercent}
          onChange={change("survivorSpendingPercent")}
        />
        <InputField
          type="number"
          label="Tax allowance (%)"
          hint="Added to every withdrawal to cover tax."
          value={draft.taxAllowancePercent}
          onChange={change("taxAllowancePercent")}
        />
        <InputField
          type="number"
          label="Expected return (%)"
          hint="Before inflation."
          value={draft.expectedReturn}
          onChange={change("expectedReturn")}
        />
        <InputField
          type="number"
          label="Inflation (%)"
          value={draft.inflationRate}
          onChange={change("inflationRate")}
        />
        <InputField
          type="number"
          label="Volatility (%)"
          hint="How much returns swing from year to year."
          value={draft.volatility}
          onChange={change("volatility")}
        />
        <InputField
          type="number"
          label="Healthcare growth (%)"
          hint="Points a year above inflation."
          value={draft.healthcareGrowth}
          onChange={change("healthcareGrowth")}
        />
        <InputField
          type="number"
          label="Plan to age"
          hint="The money has to last until the youngest person reaches this age."
          value={draft.planToAge}
          onChange={change("planToAge")}
        />
        <Field label="Filing status">
          <select
            className="input"
            value={draft.filingStatus}
            onChange={(e) => change("filingStatus")(e.target.value as FilingStatus)}
          >
            {(Object.keys(FILING_STATUS_LABELS) as FilingStatus[]).map((v) => (
              <option key={v} value={v}>
                {FILING_STATUS_LABELS[v]}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <CheckboxField
        label="A working partner's health plan covers anyone who has retired"
        checked={draft.partnerCoverage}
        onChange={change("partnerCoverage")}
      />

      <div className="space-y-3">
        <CheckboxField label="Plan for a Social Security cut" checked={cutOn} onChange={toggleCut} />
        {cutOn && (
          <div className="grid gap-3 sm:grid-cols-2">
            <InputField
              type="number"
              label="Cut (%)"
              value={draft.ssCutPercent}
              onChange={change("ssCutPercent")}
            />
            <InputField
              type="number"
              label="First year of the cut"
              value={draft.ssCutStartYear}
              onChange={change("ssCutStartYear")}
            />
          </div>
        )}
      </div>

      <FormButtons error={error} busy={busy} onCancel={onDone} />
    </form>
  );
}
