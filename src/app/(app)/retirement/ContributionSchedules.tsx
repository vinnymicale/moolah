"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { deleteScheduleAction, updateScheduleAction } from "@/actions/retirement";
import { formatUSD } from "@/lib/money";
import { distinctLabels, useCardForms, useRequest } from "./card-forms";
import { Field } from "./SettingsFields";
import type { ContributionScheduleDTO, PersonDetails, RetirementAccountDTO } from "@/lib/queries/retirement";

const FREQUENCY_LABEL: Record<ContributionScheduleDTO["frequency"], string> = {
  DAILY: "daily",
  WEEKLY: "weekly",
  BIWEEKLY: "every 2 weeks",
  MONTHLY: "monthly",
  YEARLY: "yearly",
};

const SOURCE_LABEL: Record<ContributionScheduleDTO["source"], string> = {
  EMPLOYEE_PRETAX: "Pre-tax",
  EMPLOYEE_ROTH: "Roth",
  AFTER_TAX: "After-tax",
  EMPLOYER_MATCH: "Employer match",
  ROLLOVER: "Rollover",
};

function cadence(s: ContributionScheduleDTO): string {
  const base = FREQUENCY_LABEL[s.frequency];
  return s.interval > 1 ? `every ${s.interval} × ${base}` : base;
}

/**
 * What the projection actually assumes you contribute, stated both ways. A
 * dollar schedule shows the share of salary it works out to, which is the only
 * place the drift from an intended round percentage becomes visible - so this
 * is also where you switch it to a percent and make that drift go away.
 */
export function ContributionSchedules({
  people,
  schedules,
  accounts,
  canManage,
}: {
  people: PersonDetails[];
  schedules: ContributionScheduleDTO[];
  accounts: RetirementAccountDTO[];
  canManage: boolean;
}) {
  const { cardRef, headingRef, isOpen, openForm, closeForm, focusHeading, findRow } = useCardForms();
  if (schedules.length === 0) return null;

  const owned = new Set(people.flatMap((p) => p.schedules.map((s) => s.id)));
  const groups = [
    ...people.map((p) => ({ key: p.personId, name: p.name, schedules: p.schedules })),
    { key: "shared", name: "Joint or no owner", schedules: schedules.filter((s) => !owned.has(s.id)) },
  ].filter((g) => g.schedules.length > 0);
  const labels = distinctLabels(
    groups.flatMap((g) =>
      g.schedules.map((s) => ({
        id: s.id,
        label: `${s.accountName}, ${SOURCE_LABEL[s.source]}, ${formatUSD(s.amount)} ${cadence(s)}`,
        detail: g.name,
      })),
    ),
  );

  return (
    <div id="contributions" ref={cardRef} className="card mb-5 scroll-mt-20 p-4">
      <h2 ref={headingRef} tabIndex={-1} className="mb-3 text-sm font-semibold">
        Contribution schedules
      </h2>
      <div className="space-y-4">
        {groups.map((g) => (
          <section key={g.key}>
            {people.length > 1 && <h3 className="mb-2 text-sm font-medium">{g.name}</h3>}
            <ScheduleList
              schedules={g.schedules}
              accounts={accounts}
              canManage={canManage}
              labels={labels}
              forms={{ isOpen, openForm, closeForm, focusHeading, findRow }}
            />
          </section>
        ))}
      </div>
      <p className="mt-3 text-xs text-muted">
        Percent-based schedules rise with salary. Fixed-dollar ones stay flat, so their share of pay
        shrinks with each raise.
      </p>
    </div>
  );
}

function ScheduleList({
  schedules,
  accounts,
  canManage,
  labels,
  forms: { isOpen, openForm, closeForm, focusHeading, findRow },
}: {
  schedules: ContributionScheduleDTO[];
  accounts: RetirementAccountDTO[];
  canManage: boolean;
  labels: Map<string, string>;
  forms: Omit<ReturnType<typeof useCardForms>, "cardRef" | "headingRef">;
}) {
  return (
    <ul className="space-y-2 text-sm">
      {schedules.map((s) =>
        isOpen(s.id) ? (
          <li key={s.id} data-form={s.id} data-row={s.id}>
            <ScheduleForm
              schedule={s}
              accounts={accounts}
              onDone={() => closeForm(s.id)}
              onDeleted={() => {
                focusHeading(findRow(s.id));
                closeForm(s.id);
              }}
            />
          </li>
        ) : (
          <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span>
              {s.accountName}
              <span className="text-muted"> · {SOURCE_LABEL[s.source]}</span>
            </span>
            <span className="flex items-baseline gap-2">
              <span className="tabular-nums">
                {formatUSD(s.amount)} {cadence(s)}
                {s.percentOfSalary !== null && (
                  <span className="text-muted">
                    {" "}
                    · {s.percentOfSalary.toFixed(1)}% of salary
                    {s.basis === "PERCENT_OF_SALARY" && " (set as a percent)"}
                  </span>
                )}
              </span>
              {canManage && (
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  aria-label={`Edit ${labels.get(s.id)}`}
                  data-opens={s.id}
                  onClick={() => openForm(s.id)}
                >
                  Edit
                </button>
              )}
            </span>
          </li>
        ),
      )}
    </ul>
  );
}

function ScheduleForm({
  schedule,
  accounts,
  onDone,
  onDeleted,
}: {
  schedule: ContributionScheduleDTO;
  accounts: RetirementAccountDTO[];
  onDone: () => void;
  onDeleted: () => void;
}) {
  const router = useRouter();
  const [accountId, setAccountId] = useState(schedule.financialAccountId);
  const [basis, setBasis] = useState(schedule.basis);
  // Seeded from whichever field the current basis uses, so opening the form on a
  // dollar row and switching to percent starts from the rate it already implies.
  const [amount, setAmount] = useState(String(schedule.amount));
  const [percent, setPercent] = useState(
    schedule.percentOfSalary !== null ? schedule.percentOfSalary.toFixed(2) : "",
  );
  const [source, setSource] = useState(schedule.source);
  const [frequency, setFrequency] = useState(schedule.frequency);
  const [interval, setInterval] = useState(String(schedule.interval));
  const { busy, error, send } = useRequest();

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const input = {
      financialAccountId: accountId,
      basis,
      amount: basis === "AMOUNT" ? amount : null,
      percentOfSalary: basis === "PERCENT_OF_SALARY" ? percent : null,
      source,
      frequency,
      interval,
      // Timing isn't editable here, so it round-trips untouched.
      startDate: schedule.startDate,
      endDate: schedule.endDate,
      dayOfMonth: schedule.dayOfMonth,
      weekday: schedule.weekday,
    };
    await send(() => updateScheduleAction(schedule.id, input), () => {
      onDone();
      router.refresh();
    });
  }

  const remove = () =>
    send(() => deleteScheduleAction(schedule.id), () => {
      onDeleted();
      router.refresh();
    });

  return (
    <form onSubmit={save} className="grid gap-2 rounded border border-line p-3 sm:grid-cols-3">
      <Field label="Account">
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
      </Field>
      <Field label="Set as">
        <select
          className="input w-full"
          value={basis}
          onChange={(e) => setBasis(e.target.value as ContributionScheduleDTO["basis"])}
        >
          <option value="AMOUNT">Dollars</option>
          <option value="PERCENT_OF_SALARY">% of salary</option>
        </select>
      </Field>
      {basis === "AMOUNT" ? (
        <Field label="Amount">
          <input
            type="text"
            inputMode="decimal"
            className="input w-full"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
      ) : (
        <Field label="Percent of salary">
          <input
            type="text"
            inputMode="decimal"
            className="input w-full"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
          />
        </Field>
      )}
      <Field label="Type">
        <select
          className="input w-full"
          value={source}
          onChange={(e) => setSource(e.target.value as ContributionScheduleDTO["source"])}
        >
          {Object.entries(SOURCE_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="How often">
        <select
          className="input w-full"
          value={frequency}
          onChange={(e) => setFrequency(e.target.value as ContributionScheduleDTO["frequency"])}
        >
          {Object.entries(FREQUENCY_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Repeat interval">
        <input
          type="number"
          min="1"
          className="input w-full"
          value={interval}
          onChange={(e) => setInterval(e.target.value)}
        />
      </Field>

      {error && <p role="alert" className="text-sm text-expense sm:col-span-3">{error}</p>}

      <div className="flex gap-2 sm:col-span-3">
        <button type="submit" className="btn-primary text-xs" disabled={busy}>
          {busy ? "Saving..." : "Save"}
        </button>
        <button type="button" className="btn-ghost text-xs" onClick={onDone} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-ghost ml-auto text-xs text-expense"
          onClick={remove}
          disabled={busy}
        >
          Delete
        </button>
      </div>
    </form>
  );
}
