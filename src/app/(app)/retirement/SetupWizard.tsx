"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { finishSetupAction } from "@/actions/retirement-people";
import { PageHeader } from "@/components/ui-bits";
import type { FilingStatus } from "@/generated/prisma/enums";
import { formatUSDWhole, normalizeMoneyString } from "@/lib/money";
import type { RetirementPlanView } from "@/lib/queries/retirement-plan";
import {
  ACCOUNT_KINDS,
  isWorkplacePlan,
  KIND_LABELS,
  needsOwner,
  type AccountKind,
} from "@/lib/retirement-plan/account-kinds";
import { withLoans } from "@/lib/retirement-plan/spending";
import { PLAN_DEFAULTS } from "@/lib/retirement-plan/types";
import { withEstimate } from "@/lib/retirement-plan/ss-estimate";
import { FILING_STATUS_LABELS } from "./PlanSettingsCard";
import { CheckboxField, Field, InputField, SummaryItem } from "./SettingsFields";
import { SocialSecurityField } from "./SocialSecurityField";
import {
  canHaveMatch,
  filingStatusOf,
  JOINT,
  newAccount,
  newPerson,
  ownerOf,
  settingsOf,
  sourceOf,
  stepProblem,
  STEPS,
  toSetupInput,
  UNCHOSEN,
  type AccountDraft,
  type OwnSource,
  type PersonDraft,
  type SetupDraft,
} from "./setup-draft";

// Longer than the gap within a double-click.
const REVIEW_MIN_MS = 700;

type View = Pick<RetirementPlanView, "accounts" | "members" | "settings" | "spendingSuggestion">;

function startingDraft({ accounts, members, settings, spendingSuggestion }: View, viewerId: string | null, matched: string[]): SetupDraft {
  const viewer = members.find((m) => m.userId === viewerId);
  const spending = settings?.annualSpending ?? (spendingSuggestion && withLoans(spendingSuggestion));
  return {
    people: [newPerson("0", { name: viewer?.name ?? "", userId: viewer?.userId ?? "" })],
    accounts: accounts.map((a) => newAccount(a, matched.includes(a.id))),
    annualSpending: spending ? String(spending) : "",
    taxAllowancePercent: String(settings?.taxAllowancePercent ?? PLAN_DEFAULTS.taxAllowancePercent),
    filingStatus: null,
    savedSettings: settings,
  };
}

export function SetupWizard({
  view,
  viewerId,
  matchedAccountIds,
  todayISO,
}: {
  view: View;
  viewerId: string | null;
  /** Accounts whose employer match is already saved. */
  matchedAccountIds: string[];
  todayISO: string;
}) {
  const router = useRouter();
  const thisYear = Number(todayISO.slice(0, 4));
  const [draft, setDraft] = useState(() => startingDraft(view, viewerId, matchedAccountIds));
  const [position, setPosition] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const step = STEPS[position];
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownPosition = useRef(position);
  const shownAt = useRef(0);

  // The button that was pressed is now below a different step, so a keyboard or
  // screen reader user starts again from its heading.
  useEffect(() => {
    if (shownPosition.current === position) return;
    shownPosition.current = position;
    shownAt.current = performance.now();
    headingRef.current?.focus();
  }, [position]);

  function update(next: (prev: SetupDraft) => SetupDraft) {
    setError(null);
    setDraft(next);
  }
  const change = (patch: Partial<SetupDraft>) => update((prev) => ({ ...prev, ...patch }));
  const changePerson = (key: string, patch: Partial<PersonDraft>) =>
    update((prev) => ({ ...prev, people: prev.people.map((p) => (p.key === key ? withEstimate(p, patch, thisYear) : p)) }));
  const changeAccount = (id: string, patch: Partial<AccountDraft>) =>
    update((prev) => ({ ...prev, accounts: prev.accounts.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));

  function goTo(next: number) {
    setError(null);
    setPosition(next);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = stepProblem(step, draft, todayISO);
    if (problem) {
      setError(problem);
      return;
    }
    if (step !== "Review") {
      goTo(position + 1);
      return;
    }
    // Finish appears where Next was, so a double-click on Next would save unreviewed.
    if (performance.now() - shownAt.current < REVIEW_MIN_MS) return;
    setBusy(true);
    setError(null);
    const r = await finishSetupAction(toSetupInput(draft, todayISO));
    if (!r.ok) {
      setError(r.error);
      setBusy(false);
    }
    // Also after an error: someone else in the household may have just finished setup.
    router.refresh();
  }

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title="Set up retirement planning"
        subtitle="One plan for the whole household. Everything here can be changed later."
      />

      <ol className="mb-5 flex flex-wrap gap-2 text-xs">
        {STEPS.map((label, i) => (
          <li
            key={label}
            aria-current={i === position ? "step" : undefined}
            className={`rounded-full border px-3 py-1 ${
              i === position ? "border-brand/40 bg-brand/10 text-brand" : "border-transparent text-muted"
            }`}
          >
            {i + 1}. {label}
          </li>
        ))}
      </ol>

      <form onSubmit={submit} noValidate className="card space-y-4 p-5">
        <h2 ref={headingRef} tabIndex={-1} className="scroll-mt-20 text-sm font-semibold outline-none">
          {step}
        </h2>
        {step === "People" && (
          <PeopleStep
            people={draft.people}
            members={view.members}
            thisYear={thisYear}
            onChange={changePerson}
            onAdd={() => {
              const key = String(Math.max(...draft.people.map((p) => Number(p.key))) + 1);
              change({ people: [...draft.people, newPerson(key)] });
            }}
            onRemove={(key) => change({ people: draft.people.filter((p) => p.key !== key) })}
          />
        )}
        {step === "Accounts" && <AccountsStep draft={draft} onChange={changeAccount} />}
        {step === "Contributions" && <ContributionsStep draft={draft} onChange={changeAccount} />}
        {step === "Spending" && (
          <SpendingStep
            draft={draft}
            months={view.settings?.annualSpending ? null : (view.spendingSuggestion?.months ?? null)}
            onChange={change}
            onChangePerson={changePerson}
          />
        )}
        {step === "Review" && <ReviewStep draft={draft} />}

        {error && (
          <p role="alert" className="text-sm text-expense">
            {error}
          </p>
        )}
        <div className="flex justify-between gap-2 pt-2">
          <button
            type="button"
            className="btn-ghost"
            disabled={position === 0 || busy}
            onClick={() => goTo(position - 1)}
          >
            Back
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {step !== "Review" ? "Next" : busy ? "Saving..." : "Finish setup"}
          </button>
        </div>
      </form>
    </div>
  );
}

const labelOf = (person: PersonDraft, index: number) => person.name.trim() || `Person ${index + 1}`;

function PeopleStep({
  people,
  members,
  thisYear,
  onChange,
  onAdd,
  onRemove,
}: {
  people: PersonDraft[];
  members: View["members"];
  thisYear: number;
  onChange: (key: string, patch: Partial<PersonDraft>) => void;
  onAdd: () => void;
  onRemove: (key: string) => void;
}) {
  return (
    <>
      <p className="text-sm text-muted">
        Add everyone whose retirement this covers. They don&apos;t need a Moolah login.
      </p>
      {people.map((p, i) => {
        const set = (key: keyof PersonDraft) => (value: string) => onChange(p.key, { [key]: value });
        return (
          <fieldset key={p.key} className="rounded-lg border border-line p-3">
            <legend className="sr-only">{labelOf(p, i)}</legend>
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="min-w-0 truncate text-sm font-medium">{labelOf(p, i)}</p>
              {people.length > 1 && (
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  aria-label={`Remove ${labelOf(p, i)}`}
                  onClick={() => onRemove(p.key)}
                >
                  Remove
                </button>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <InputField type="text" label="Name" value={p.name} onChange={set("name")} />
              <Field label="Moolah login (optional)">
                <select className="input" value={p.userId} onChange={(e) => set("userId")(e.target.value)}>
                  <option value="">No login</option>
                  {members
                    .filter((m) => !people.some((other) => other.key !== p.key && other.userId === m.userId))
                    .map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name}
                      </option>
                    ))}
                </select>
              </Field>
              <InputField type="number" label="Birth year" value={p.birthYear} onChange={set("birthYear")} />
              <InputField type="number" label="Retirement age" value={p.retireAge} onChange={set("retireAge")} />
              <InputField
                type="money"
                label="Yearly salary"
                hint="Before tax. Enter 0 for someone who isn't earning."
                value={p.salary}
                onChange={set("salary")}
              />
              <InputField
                type="number"
                label="Social Security claiming age (62 to 70)"
                value={p.claimAge}
                onChange={set("claimAge")}
              />
            </div>
            <div className="mt-3">
              <SocialSecurityField
                label="Monthly Social Security at full retirement age"
                fields={p}
                thisYear={thisYear}
                onChange={set("ssMonthlyAtFra")}
              />
            </div>
          </fieldset>
        );
      })}
      <button type="button" className="btn-ghost text-xs" onClick={onAdd}>
        Add another person
      </button>
    </>
  );
}

interface AccountStepProps {
  draft: SetupDraft;
  onChange: (id: string, patch: Partial<AccountDraft>) => void;
}

function AccountsStep({ draft, onChange }: AccountStepProps) {
  const others = draft.accounts.filter((a) => !a.includedByDefault);
  const rows = (accounts: AccountDraft[]) =>
    accounts.map((a) => <AccountRow key={a.id} account={a} people={draft.people} onChange={(p) => onChange(a.id, p)} />);
  return (
    <>
      <p className="text-sm text-muted">
        Tick the accounts that will pay for retirement, and say whose they are. Leave out anything saved for
        something else, like a house.
      </p>
      {rows(draft.accounts.filter((a) => a.includedByDefault))}
      {others.length > 0 && (
        <>
          <p className="text-sm text-muted">
            These are left out unless you tick them. Include only money meant for retirement, not your emergency fund.
          </p>
          {rows(others)}
        </>
      )}
    </>
  );
}

function AccountRow({
  account: a,
  people,
  onChange,
}: {
  account: AccountDraft;
  people: PersonDraft[];
  onChange: (patch: Partial<AccountDraft>) => void;
}) {
  const owner = ownerOf(a, people);
  return (
    <div role="group" aria-label={a.name} className="rounded-lg border border-line p-3">
      <div className="flex items-start justify-between gap-2">
        <CheckboxField label={a.name} checked={a.included} onChange={(included) => onChange({ included })} />
        <span className="money text-sm text-muted">{formatUSDWhole(a.balance)}</span>
      </div>
      {a.included && (
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Kind">
              <select
                className="input"
                value={a.kind}
                onChange={(e) => onChange({ kind: e.target.value as AccountKind })}
              >
                {ACCOUNT_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
            </Field>
            {people.length > 1 && (
              <Field label="Owner">
                <select className="input" value={owner} onChange={(e) => onChange({ owner: e.target.value })}>
                  {owner === UNCHOSEN && <option value={UNCHOSEN}>Choose an owner</option>}
                  {people.map((p, i) => (
                    <option key={p.key} value={p.key}>
                      {labelOf(p, i)}
                    </option>
                  ))}
                  {!needsOwner(a.kind) && <option value={JOINT}>Joint</option>}
                </select>
              </Field>
            )}
            {a.kind === "ROTH_IRA" && (
              <InputField
                type="money"
                label="Contributed so far"
                hint="Your own deposits, without growth. They can be taken out early without a penalty."
                value={a.rothContributions}
                onChange={(rothContributions) => onChange({ rothContributions })}
              />
            )}
          </div>
          {isWorkplacePlan(a.kind) && (
            <CheckboxField label="Holds Roth money" checked={a.isRoth} onChange={(isRoth) => onChange({ isRoth })} />
          )}
          {a.kind === "K457B" && (
            <CheckboxField
              label="Government employer"
              checked={a.governmental}
              onChange={(governmental) => onChange({ governmental })}
            />
          )}
        </div>
      )}
    </div>
  );
}

const FREQUENCY_LABELS: Record<AccountDraft["frequency"], string> = {
  WEEKLY: "Weekly",
  BIWEEKLY: "Every 2 weeks",
  MONTHLY: "Monthly",
};
const SOURCE_LABELS: Record<OwnSource, string> = {
  EMPLOYEE_PRETAX: "Pre-tax",
  EMPLOYEE_ROTH: "Roth",
  AFTER_TAX: "After-tax",
};

function options<T extends string>(labels: Record<T, string>) {
  return (Object.keys(labels) as T[]).map((value) => (
    <option key={value} value={value}>
      {labels[value]}
    </option>
  ));
}

function ContributionsStep({ draft, onChange }: AccountStepProps) {
  const included = draft.accounts.filter((a) => a.included);
  if (included.length === 0) {
    return <p className="text-sm text-muted">No accounts are ticked, so there is nothing to contribute to yet.</p>;
  }
  return (
    <>
      <p className="text-sm text-muted">Add what goes in regularly. Skip any account that gets nothing.</p>
      {included.map((a) => (
        <ContributionRow
          key={a.id}
          account={a}
          joint={ownerOf(a, draft.people) === JOINT}
          onChange={(patch) => onChange(a.id, patch)}
        />
      ))}
    </>
  );
}

function ContributionRow({
  account: a,
  joint,
  onChange,
}: {
  account: AccountDraft;
  joint: boolean;
  onChange: (patch: Partial<AccountDraft>) => void;
}) {
  return (
    <div role="group" aria-label={a.name} className="space-y-3 rounded-lg border border-line p-3">
      <p className="text-sm font-medium">{a.name}</p>
      {a.hasSchedule ? (
        <p className="text-sm text-muted">A regular contribution is already saved.</p>
      ) : (
        <CheckboxField
          label="Regular contribution"
          checked={a.contributes}
          onChange={(contributes) => onChange({ contributes })}
        />
      )}
      {a.contributes && !a.hasSchedule && (
        <div className="grid items-end gap-3 sm:grid-cols-2">
          <InputField
            type="money"
            label={a.basis === "AMOUNT" ? "Amount each time" : "Percent of salary"}
            value={a.size}
            onChange={(size) => onChange({ size })}
          />
          <Field label="Entered as">
            <select
              className="input"
              value={a.basis}
              onChange={(e) => onChange({ basis: e.target.value as AccountDraft["basis"] })}
            >
              <option value="AMOUNT">Dollars</option>
              {/* A joint account has no one salary to take a percent of. */}
              {(!joint || a.basis === "PERCENT_OF_SALARY") && <option value="PERCENT_OF_SALARY">% of salary</option>}
            </select>
          </Field>
          <Field label="How often">
            <select
              className="input"
              value={a.frequency}
              onChange={(e) => onChange({ frequency: e.target.value as AccountDraft["frequency"] })}
            >
              {options(FREQUENCY_LABELS)}
            </select>
          </Field>
          <Field label="Type">
            <select
              className="input"
              value={sourceOf(a)}
              onChange={(e) => onChange({ source: e.target.value as OwnSource })}
            >
              {options(SOURCE_LABELS)}
            </select>
          </Field>
        </div>
      )}
      {canHaveMatch(a.kind) &&
        (a.hasMatch ? (
          <p className="text-sm text-muted">An employer match is already saved.</p>
        ) : (
          <CheckboxField label="Employer match" checked={a.matched} onChange={(matched) => onChange({ matched })} />
        ))}
      {canHaveMatch(a.kind) && a.matched && !a.hasMatch && (
        <div>
          <div className="grid items-end gap-3 sm:grid-cols-2">
            <InputField
              type="number"
              label="Match (%)"
              value={a.matchPercent}
              onChange={(matchPercent) => onChange({ matchPercent })}
            />
            <InputField
              type="number"
              label="Of the first (% of salary)"
              value={a.matchUpTo}
              onChange={(matchUpTo) => onChange({ matchUpTo })}
            />
          </div>
          <p className="mt-1 text-xs text-muted">For example, 100% of the first 3% of salary.</p>
        </div>
      )}
    </div>
  );
}

function SpendingStep({
  draft,
  months,
  onChange,
  onChangePerson,
}: {
  draft: SetupDraft;
  /** Months of transactions behind the filled-in amount, or null when it didn't come from them. */
  months: number | null;
  onChange: (patch: Partial<SetupDraft>) => void;
  onChangePerson: (key: string, patch: Partial<PersonDraft>) => void;
}) {
  const { expectedReturn, inflationRate, planToAge } = settingsOf(draft);
  return (
    <>
      <InputField
        type="money"
        label="Yearly spending in retirement"
        hint={
          months === null
            ? "In today's dollars, for the whole household. Leave out healthcare and tax, which the plan adds."
            : `Filled in from ${months} months of your transactions, loan payments included. It leaves out healthcare and tax, which the plan adds, and large one-off purchases.`
        }
        value={draft.annualSpending}
        onChange={(annualSpending) => onChange({ annualSpending })}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <InputField
          type="number"
          label="Tax allowance (%)"
          hint="Added to every withdrawal to cover tax."
          value={draft.taxAllowancePercent}
          onChange={(taxAllowancePercent) => onChange({ taxAllowancePercent })}
        />
        <Field label="Filing status">
          <select
            className="input"
            value={filingStatusOf(draft)}
            onChange={(e) => onChange({ filingStatus: e.target.value as FilingStatus })}
          >
            {options(FILING_STATUS_LABELS)}
          </select>
        </Field>
      </div>
      {draft.people.map((p, i) => (
        <fieldset key={p.key} className="rounded-lg border border-line p-3">
          <legend className="sr-only">Healthcare for {labelOf(p, i)}</legend>
          <p className="mb-3 text-sm font-medium">Healthcare for {labelOf(p, i)}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <InputField
              type="money"
              label="Before 65, per year"
              hint="Full price, without subsidies. Lower retirement income can cut this a lot."
              value={p.healthcarePre65}
              onChange={(healthcarePre65) => onChangePerson(p.key, { healthcarePre65 })}
            />
            <InputField
              type="money"
              label="From 65, per year"
              hint="Medicare premiums and out-of-pocket costs. Leaves out long-term care."
              value={p.healthcareFrom65}
              onChange={(healthcareFrom65) => onChangePerson(p.key, { healthcareFrom65 })}
            />
          </div>
        </fieldset>
      ))}
      <p className="text-xs text-muted">
        The plan starts with a {String(expectedReturn)}% return, {String(inflationRate)}% inflation and money that
        lasts to age {String(planToAge)}. You can change these in Plan settings afterwards.
      </p>
    </>
  );
}

/** Typed money as it will be saved. Every step has been checked by now. */
const typedMoney = (value: string) => formatUSDWhole(normalizeMoneyString(value) ?? 0);

function ReviewStep({ draft }: { draft: SetupDraft }) {
  const { people, accounts } = draft;
  const included = accounts.filter((a) => a.included);
  const contributionText = (a: AccountDraft) => {
    if (a.hasSchedule) return "Contribution already saved";
    if (!a.contributes) return "No regular contribution";
    const size = a.basis === "AMOUNT" ? typedMoney(a.size) : `${a.size}% of salary`;
    return `${size} ${FREQUENCY_LABELS[a.frequency].toLowerCase()}`;
  };
  const matchText = (a: AccountDraft) => {
    if (!canHaveMatch(a.kind)) return "";
    if (a.hasMatch) return ", match already saved";
    return a.matched ? `, ${a.matchPercent}% match on the first ${a.matchUpTo}%` : "";
  };

  return (
    <>
      <p className="text-sm text-muted">Check these, then finish to see when you can retire.</p>
      {people.map((p, i) => (
        <section key={p.key}>
          <h3 className="mb-2 text-sm font-medium">{labelOf(p, i)}</h3>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <SummaryItem label="Birth year" value={p.birthYear} />
            <SummaryItem label="Retires at" value={p.retireAge} />
            <SummaryItem label="Salary" value={typedMoney(p.salary)} />
            <SummaryItem label="Social Security" value={`${typedMoney(p.ssMonthlyAtFra)}/mo at ${p.claimAge}`} />
            <SummaryItem label="Healthcare before 65" value={`${typedMoney(p.healthcarePre65)}/yr`} />
            <SummaryItem label="Healthcare from 65" value={`${typedMoney(p.healthcareFrom65)}/yr`} />
          </dl>
        </section>
      ))}
      <section>
        <h3 className="mb-2 text-sm font-medium">Accounts</h3>
        {included.length === 0 && <p className="text-sm text-muted">None counted.</p>}
        <ul className="space-y-2 text-sm">
          {included.map((a) => {
            const owner = people.findIndex((p) => p.key === ownerOf(a, people));
            return (
              <li key={a.id}>
                {a.name}
                <span className="block text-xs text-muted">
                  {KIND_LABELS[a.kind]}, {owner === -1 ? "joint" : labelOf(people[owner], owner)}. {contributionText(a)}
                  {matchText(a)}.
                </span>
              </li>
            );
          })}
        </ul>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-medium">Spending</h3>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <SummaryItem label="Yearly spending" value={typedMoney(draft.annualSpending)} />
          <SummaryItem label="Tax allowance" value={`${draft.taxAllowancePercent}%`} />
          <SummaryItem label="Filing status" value={FILING_STATUS_LABELS[filingStatusOf(draft)]} />
        </dl>
      </section>
    </>
  );
}
