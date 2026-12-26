"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { saveEmployerMatchAction } from "@/actions/retirement";
import { saveAccountSettingsAction } from "@/actions/retirement-people";
import { formatUSDWhole } from "@/lib/money";
import type { EmployerMatchDTO } from "@/lib/queries/retirement";
import type { PersonDTO, PlanAccountDTO } from "@/lib/queries/retirement-plan";
import {
  ACCOUNT_KINDS,
  KIND_LABELS,
  isWorkplacePlan,
  needsOwner,
  type AccountKind,
} from "@/lib/retirement-plan/account-kinds";
import { useCardForms, useRequest } from "./card-forms";
import { CheckboxField, Field, InputField } from "./SettingsFields";
import { canHaveMatch } from "./setup-draft";

const CASH_NOTE = "Include only money meant for retirement, not your emergency fund.";
const MAX_TIERS = 5;

export function AccountSettingsCard({
  accounts,
  people,
  employerMatches,
  canManage,
}: {
  accounts: PlanAccountDTO[];
  people: PersonDTO[];
  employerMatches: EmployerMatchDTO[];
  canManage: boolean;
}) {
  const { cardRef, headingRef, isOpen, openForm, closeForm, focusHeading } = useCardForms();
  const rowMoving = useRef(false);

  // Including or leaving out an account moves its row, and the button that had focus goes with it.
  useEffect(() => {
    if (!rowMoving.current) return;
    rowMoving.current = false;
    focusHeading();
  }, [accounts, focusHeading]);

  const ownerless = accounts.filter((a) => a.needsOwner);
  const inPlan = [...ownerless, ...accounts.filter((a) => a.included && !a.needsOwner)];
  const leftOut = accounts.filter((a) => !a.included);

  const rowFor = (a: PlanAccountDTO) => (
    <AccountRow
      key={a.id}
      account={a}
      people={people}
      match={employerMatches.find((m) => m.financialAccountId === a.id) ?? null}
      canManage={canManage}
      isOpen={isOpen}
      onOpen={openForm}
      onClose={closeForm}
      onMove={() => {
        rowMoving.current = true;
      }}
    />
  );

  return (
    <div id="accounts" ref={cardRef} className="card mb-5 scroll-mt-20 p-4">
      <h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold">
        Accounts
      </h2>
      <p className="mt-1 text-xs text-muted">
        Which accounts pay for retirement, and whose they are. This doesn&apos;t change the rest of Moolah.
      </p>

      {ownerless.length > 0 && <OwnerNotice names={ownerless.map((a) => a.name)} />}

      <ul className="mt-4 space-y-4 divide-y divide-line *:not-last:pb-4">{inPlan.map(rowFor)}</ul>

      {leftOut.length > 0 && (
        <details className="mt-4 border-t border-line pt-3">
          <summary className="cursor-pointer text-sm text-muted">Left out ({leftOut.length})</summary>
          {leftOut.some((a) => a.kind === "CASH") && (
            <p className="mt-2 text-xs text-muted">Cash accounts: {CASH_NOTE}</p>
          )}
          <ul className="mt-3 space-y-4 divide-y divide-line *:not-last:pb-4">{leftOut.map(rowFor)}</ul>
        </details>
      )}
    </div>
  );
}

function OwnerNotice({ names }: { names: string[] }) {
  const one = names.length === 1;
  return (
    <p className="mt-3 rounded-lg border border-line p-3 text-sm">
      <span className="font-medium">
        {one ? `${names[0]} needs an owner.` : `These accounts need an owner: ${names.join(", ")}.`}
      </span>{" "}
      Until {one ? "it has" : "they have"} one, percent-of-salary contributions and employer matches for{" "}
      {one ? "it" : "them"} aren&apos;t counted.
    </p>
  );
}

function matchText(match: EmployerMatchDTO | null): string {
  const tiers = match?.tiers.filter((t) => t.matchPercent > 0) ?? [];
  if (!match || tiers.length === 0) return "None";
  // Tiers stack in order, so one that matches nothing still moves the next one along.
  const parts = match.tiers.map(
    (t, i) => `${t.matchPercent}% of the ${i === 0 ? "first" : "next"} ${t.upToPercentOfSalary}%`,
  );
  const cap = match.annualCap === null ? "" : `, up to ${formatUSDWhole(match.annualCap)} a year`;
  return `${parts.join(", then ")} of salary${cap}`;
}

function AccountRow({
  account: a,
  people,
  match,
  canManage,
  isOpen,
  onOpen,
  onClose,
  onMove,
}: {
  account: PlanAccountDTO;
  people: PersonDTO[];
  match: EmployerMatchDTO | null;
  canManage: boolean;
  isOpen: (key: string) => boolean;
  onOpen: (key: string) => void;
  onClose: (key: string) => void;
  /** The save moves this row to the other list. */
  onMove: () => void;
}) {
  const settingsKey = `settings:${a.id}`;
  const matchKey = `match:${a.id}`;
  const editingSettings = isOpen(settingsKey);
  const owner = people.find((p) => p.id === a.ownerId)?.name ?? (needsOwner(a.kind) ? "No owner" : "Joint");
  // Two people can each have a "Roth IRA".
  const label = `${a.name} (${owner})`;
  const details = [KIND_LABELS[a.kind], owner];
  if (isWorkplacePlan(a.kind) && a.isRoth) details.push("Holds Roth money");
  if (a.kind === "K457B") details.push(a.governmental ? "Government employer" : "Not a government employer");
  if (a.kind === "ROTH_IRA") details.push(`${formatUSDWhole(a.rothContributions)} contributed so far`);

  return (
    <li>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium wrap-break-word">{a.name}</h3>
          {!editingSettings && <p className="mt-0.5 text-xs text-muted">{details.join(" · ")}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="money text-sm">{formatUSDWhole(a.balance)}</span>
          {canManage && !editingSettings && (
            <button
              type="button"
              className="btn-ghost text-xs"
              aria-label={`Edit ${label}`}
              data-opens={settingsKey}
              onClick={() => onOpen(settingsKey)}
            >
              Edit
            </button>
          )}
        </div>
      </div>

      {editingSettings ? (
        <div data-form={settingsKey}>
          <SettingsForm account={a} people={people} onDone={() => onClose(settingsKey)} onMove={onMove} />
        </div>
      ) : (
        a.included && a.kind === "CASH" && <p className="mt-1 text-xs text-muted">{CASH_NOTE}</p>
      )}

      {canHaveMatch(a.kind) &&
        (isOpen(matchKey) ? (
          <div data-form={matchKey}>
            <MatchForm account={a} match={match} onDone={() => onClose(matchKey)} />
          </div>
        ) : (
          <div className="mt-2 flex items-start justify-between gap-3">
            <p className="text-xs">
              <span className="text-muted">Employer match:</span> <span>{matchText(match)}</span>
            </p>
            {canManage && (
              <button
                type="button"
                className="btn-ghost shrink-0 text-xs"
                aria-label={`Edit match for ${label}`}
                data-opens={matchKey}
                onClick={() => onOpen(matchKey)}
              >
                Edit match
              </button>
            )}
          </div>
        ))}
    </li>
  );
}

function SettingsForm({
  account: a,
  people,
  onDone,
  onMove,
}: {
  account: PlanAccountDTO;
  people: PersonDTO[];
  onDone: () => void;
  onMove: () => void;
}) {
  const router = useRouter();
  const [included, setIncluded] = useState(a.included);
  const [kind, setKind] = useState(a.kind);
  const [ownerId, setOwnerId] = useState(a.ownerId ?? "");
  const [isRoth, setIsRoth] = useState(a.isRoth);
  const [governmental, setGovernmental] = useState(a.governmental);
  const [rothContributions, setRothContributions] = useState(String(a.rothContributions));
  const { busy, error, send } = useRequest();

  async function save(e: React.FormEvent) {
    e.preventDefault();
    await send(
      () =>
        saveAccountSettingsAction(a.id, {
          included,
          kind,
          personId: ownerId || null,
          isRoth,
          governmental,
          // Hidden for other kinds, so a cleared one must not block the save.
          rothContributions: kind === "ROTH_IRA" ? rothContributions : 0,
        }),
      () => {
        if (included !== a.included) onMove();
        onDone();
        router.refresh();
      },
    );
  }

  return (
    <form onSubmit={save} className="mt-3 space-y-3">
      <div>
        <CheckboxField label="Include in the plan" checked={included} onChange={setIncluded} />
        {kind === "CASH" && <p className="mt-1 text-xs text-muted">{CASH_NOTE}</p>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Kind">
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as AccountKind)}>
            {ACCOUNT_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Owner">
          <select className="input" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            {!needsOwner(kind) && <option value="">Joint</option>}
            {needsOwner(kind) && !included && <option value="">No owner</option>}
            {needsOwner(kind) && included && ownerId === "" && <option value="">Choose an owner</option>}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        {kind === "ROTH_IRA" && (
          <InputField
            type="money"
            label="Contributed so far"
            hint="Your own deposits, without growth. They can be taken out early without a penalty."
            value={rothContributions}
            onChange={setRothContributions}
          />
        )}
      </div>
      {isWorkplacePlan(kind) && <CheckboxField label="Holds Roth money" checked={isRoth} onChange={setIsRoth} />}
      {kind === "K457B" && (
        <CheckboxField label="Government employer" checked={governmental} onChange={setGovernmental} />
      )}
      <FormButtons error={error} busy={busy} onCancel={onDone} />
    </form>
  );
}

function MatchForm({
  account,
  match,
  onDone,
}: {
  account: PlanAccountDTO;
  match: EmployerMatchDTO | null;
  onDone: () => void;
}) {
  const router = useRouter();
  const [tiers, setTiers] = useState(() =>
    match && match.tiers.length > 0
      ? match.tiers.map((t) => ({
          matchPercent: String(t.matchPercent),
          upToPercentOfSalary: String(t.upToPercentOfSalary),
        }))
      : [{ matchPercent: "", upToPercentOfSalary: "" }],
  );
  const [annualCap, setAnnualCap] = useState(match?.annualCap == null ? "" : String(match.annualCap));
  const { busy, error, send } = useRequest();

  const changeTier = (index: number, patch: Partial<(typeof tiers)[number]>) =>
    setTiers((prev) => prev.map((t, i) => (i === index ? { ...t, ...patch } : t)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    await send(
      () =>
        saveEmployerMatchAction({
          financialAccountId: account.id,
          tiers,
          annualCap: annualCap.trim() === "" ? null : annualCap,
        }),
      () => {
        onDone();
        router.refresh();
      },
    );
  }

  return (
    <form onSubmit={save} aria-label={`Employer match for ${account.name}`} className="mt-3 space-y-3">
      <p className="text-xs text-muted">
        Tiers apply in order: &ldquo;100% of the first 3%, then 50% of the next 2%&rdquo; is two tiers. Only
        pre-tax and Roth contributions earn a match. If there&apos;s no match, enter 0%.
      </p>
      {tiers.map((t, i) => (
        <div key={i} role="group" aria-label={`Tier ${i + 1}`}>
          <div className="grid grid-cols-2 items-end gap-3">
            <InputField
              type="number"
              label="Match (%)"
              value={t.matchPercent}
              onChange={(matchPercent) => changeTier(i, { matchPercent })}
            />
            <InputField
              type="number"
              label={`Of the ${i === 0 ? "first" : "next"} (% of salary)`}
              value={t.upToPercentOfSalary}
              onChange={(upToPercentOfSalary) => changeTier(i, { upToPercentOfSalary })}
            />
          </div>
          {tiers.length > 1 && (
            <button
              type="button"
              className="btn-ghost mt-2 text-xs"
              aria-label={`Remove tier ${i + 1}`}
              onClick={() => setTiers((prev) => prev.filter((_, n) => n !== i))}
            >
              Remove
            </button>
          )}
        </div>
      ))}
      {tiers.length < MAX_TIERS && (
        <button
          type="button"
          className="btn-ghost text-xs"
          onClick={() => setTiers((prev) => [...prev, { matchPercent: "", upToPercentOfSalary: "" }])}
        >
          Add tier
        </button>
      )}
      <InputField type="money" label="Yearly cap (optional)" value={annualCap} onChange={setAnnualCap} />
      <FormButtons error={error} busy={busy} onCancel={onDone} />
    </form>
  );
}

function FormButtons({ error, busy, onCancel }: { error: string | null; busy: boolean; onCancel: () => void }) {
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-expense">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving..." : "Save"}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </>
  );
}
