"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createScheduleAction, deleteScheduleAction, updateScheduleAction } from "@/actions/retirement";
import { formatUSD } from "@/lib/money";
import { distinctLabels, useCardForms, useRequest } from "./card-forms";
import { Field } from "./SettingsFields";
import { matchPays, usualSource } from "./setup-draft";
import type { ContributionScheduleDTO, EmployerMatchDTO, PersonDetails } from "@/lib/queries/retirement";
import type { PlanAccountDTO } from "@/lib/queries/retirement-plan";

const NEW = "new";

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
 * Each regular contribution, stated both ways. A dollar schedule shows the share
 * of salary it works out to, which is the only place the drift from an intended
 * round percentage becomes visible - so this is also where you switch it to a
 * percent and make that drift go away.
 */
export function ContributionSchedules({
  people,
  schedules,
  accounts,
  employerMatches,
  todayISO,
  canManage,
}: {
  people: PersonDetails[];
  schedules: ContributionScheduleDTO[];
  /** Every account, included in the plan or not. */
  accounts: PlanAccountDTO[];
  employerMatches: EmployerMatchDTO[];
  /** The page's date. The browser's can be a day ahead, which would hide a new schedule until then. */
  todayISO: string;
  canManage: boolean;
}) {
  const { cardRef, headingRef, isOpen, openForm, closeForm, focusHeading, findRow } = useCardForms();
  if (schedules.length === 0 && !canManage) return null;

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

  const accountLabels = distinctLabels(
    accounts.map((a) => ({
      id: a.id,
      label: a.name,
      detail: people.find((p) => p.personId === a.ownerId)?.name ?? "no owner",
    })),
  );
  const choices = accounts.map((a) => ({ ...a, name: accountLabels.get(a.id)! }));
  const matched = new Set(employerMatches.filter(matchPays).map((m) => m.financialAccountId));
  const canAdd = canManage && accounts.some((a) => a.included);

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
              accounts={choices}
              matched={matched}
              todayISO={todayISO}
              canManage={canManage}
              labels={labels}
              forms={{ isOpen, openForm, closeForm, focusHeading, findRow }}
            />
          </section>
        ))}
      </div>
      {schedules.length > 0 ? (
        <p className="mt-3 text-xs text-muted">
          Percent-based schedules rise with salary. Fixed-dollar ones stay flat, so their share of pay
          shrinks with each raise.
        </p>
      ) : (
        <p className="text-sm text-muted">
          No schedules yet.{" "}
          {canAdd
            ? "Add what you put in regularly, so the plan counts it."
            : "Include an account in the plan first, under Accounts."}
        </p>
      )}

      {isOpen(NEW) && (
        <section className="mt-4 border-t border-line pt-3" data-form={NEW}>
          <h3 className="mb-3 text-sm font-medium">New schedule</h3>
          <ScheduleForm
            schedule={null}
            accounts={choices}
            matched={matched}
            todayISO={todayISO}
            onDone={() => closeForm(NEW)}
          />
        </section>
      )}
      {canAdd && !isOpen(NEW) && (
        <button
          type="button"
          className="btn-ghost mt-4 text-xs"
          data-opens={NEW}
          onClick={() => openForm(NEW)}
        >
          Add a schedule
        </button>
      )}
    </div>
  );
}

function ScheduleList({
  schedules,
  accounts,
  matched,
  todayISO,
  canManage,
  labels,
  forms: { isOpen, openForm, closeForm, focusHeading, findRow },
}: {
  schedules: ContributionScheduleDTO[];
  accounts: PlanAccountDTO[];
  matched: ReadonlySet<string>;
  todayISO: string;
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
              matched={matched}
              todayISO={todayISO}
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
  matched,
  todayISO,
  onDone,
  onDeleted,
}: {
  /** Null to add one. */
  schedule: ContributionScheduleDTO | null;
  accounts: PlanAccountDTO[];
  /** Accounts whose match formula pays something. */
  matched: ReadonlySet<string>;
  todayISO: string;
  onDone: () => void;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  // An existing schedule keeps its account even if that has since left the plan.
  const choices = accounts.filter((a) => a.included || a.id === schedule?.financialAccountId);
  const [chosenId, setChosenId] = useState(schedule?.financialAccountId);
  const [basis, setBasis] = useState(schedule?.basis ?? "AMOUNT");
  // Seeded from whichever field the current basis uses, so opening the form on a
  // dollar row and switching to percent starts from the rate it already implies.
  const [amount, setAmount] = useState(schedule ? String(schedule.amount) : "");
  const [percent, setPercent] = useState(
    schedule?.percentOfSalary != null ? schedule.percentOfSalary.toFixed(2) : "",
  );
  const [chosenSource, setChosenSource] = useState(schedule?.source ?? null);
  const [frequency, setFrequency] = useState(schedule?.frequency ?? "MONTHLY");
  const [interval, setInterval] = useState(String(schedule?.interval ?? 1));
  const { busy, error, send } = useRequest();

  // The chosen account can leave the plan while this is open. Save the one on show, not the one that left.
  const account =
    choices.find((a) => a.id === chosenId) ??
    (schedule ? choices.find((a) => a.id === schedule.financialAccountId) : choices[0]);
  const accountId = account?.id ?? schedule?.financialAccountId;
  const source = chosenSource ?? (account ? usualSource(account) : "EMPLOYEE_PRETAX");
  const byPercent = basis === "PERCENT_OF_SALARY";
  const hasOwner = (a: PlanAccountDTO | undefined) => a !== undefined && a.ownerId !== null;
  // The plan leaves out the match of an account that has no owner or isn't in it.
  const matchCounted = account !== undefined && account.included && hasOwner(account) && matched.has(account.id);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!accountId) return;
    const input = {
      financialAccountId: accountId,
      basis,
      amount: basis === "AMOUNT" ? amount : null,
      percentOfSalary: basis === "PERCENT_OF_SALARY" ? percent : null,
      source,
      frequency,
      interval,
      // Timing isn't editable here. An existing schedule keeps its own, and a new
      // one repeats from today.
      startDate: schedule?.startDate ?? todayISO,
      endDate: schedule?.endDate ?? null,
      dayOfMonth: schedule?.dayOfMonth ?? null,
      weekday: schedule?.weekday ?? null,
    };
    await send(() => (schedule ? updateScheduleAction(schedule.id, input) : createScheduleAction(input)), () => {
      onDone();
      router.refresh();
    });
  }

  const remove = (id: string) =>
    send(() => deleteScheduleAction(id), () => {
      onDeleted?.();
      router.refresh();
    });

  return (
    <form onSubmit={save} className="grid gap-2 rounded border border-line p-3 sm:grid-cols-3">
      <Field label="Account">
        <select
          className="input w-full"
          value={accountId}
          onChange={(e) => setChosenId(e.target.value)}
        >
          {choices.map((a) => (
            <option key={a.id} value={a.id} disabled={byPercent && !hasOwner(a)}>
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
          <option value="PERCENT_OF_SALARY" disabled={!hasOwner(account)}>
            % of salary
          </option>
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
          onChange={(e) => setChosenSource(e.target.value as ContributionScheduleDTO["source"])}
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

      {source === "EMPLOYER_MATCH" && matchCounted && (
        <p className="text-xs text-muted sm:col-span-3">
          The match formula is already counted. Use this only for other employer money.
        </p>
      )}
      {!schedule && (
        <p className="text-xs text-muted sm:col-span-3">
          {account
            ? "Starts today and repeats from this day."
            : "Include an account in the plan first, under Accounts."}
        </p>
      )}
      {account && !(byPercent ? choices : [account]).every(hasOwner) && (
        <p className="text-xs text-muted sm:col-span-3">A percent of salary needs an account with one owner.</p>
      )}
      {error && <p role="alert" className="text-sm text-expense sm:col-span-3">{error}</p>}

      <div className="flex gap-2 sm:col-span-3">
        <button type="submit" className="btn-primary text-xs" disabled={busy || !accountId}>
          {busy ? "Saving..." : "Save"}
        </button>
        <button type="button" className="btn-ghost text-xs" onClick={onDone} disabled={busy}>
          Cancel
        </button>
        {schedule && (
          <button
            type="button"
            className="btn-ghost ml-auto text-xs text-expense"
            onClick={() => remove(schedule.id)}
            disabled={busy}
          >
            Delete
          </button>
        )}
      </div>
    </form>
  );
}
