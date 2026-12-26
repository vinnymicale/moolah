"use client";

import { useCallback, useState } from "react";
import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { deletePersonAction, savePersonAction } from "@/actions/retirement-people";
import ConfirmDeleteButton from "@/components/ConfirmDeleteButton";
import { Modal } from "@/components/Modal";
import type { FilingStatus } from "@/generated/prisma/enums";
import { formatUSDWhole } from "@/lib/money";
import type { PersonDTO, RetirementPlanView } from "@/lib/queries/retirement-plan";
import { withEstimate } from "@/lib/retirement-plan/ss-estimate";
import { PLAN_DEFAULTS, type SimItem } from "@/lib/retirement-plan/types";
import { distinctLabels, useCardForms, useRequest } from "./card-forms";
import { CheckboxField, Field, FormButtons, InputField, SummaryItem } from "./SettingsFields";
import { SocialSecurityField } from "./SocialSecurityField";

type Members = RetirementPlanView["members"];

const NEW = "new";

export function PeopleCard({
  people,
  items,
  members,
  filingStatus,
  thisYear,
  canManage,
}: {
  people: PersonDTO[];
  /** Every dated item. Deleting a person deletes theirs. */
  items: SimItem[];
  members: Members;
  filingStatus?: FilingStatus;
  thisYear: number;
  canManage: boolean;
}) {
  const router = useRouter();
  const { cardRef, headingRef, isOpen, openForm, closeForm, focusHeading, findRow } = useCardForms();
  const { error, send } = useRequest();
  const [deleting, setDeleting] = useState<PersonDTO | null>(null);
  const stopDeleting = useCallback(() => setDeleting(null), []);
  const itemsOf = (id: string) => items.filter((item) => item.personId === id);

  const labels = distinctLabels(people.map((p) => ({ id: p.id, label: p.name, detail: `born ${p.birthYear}` })));

  const remove = (id: string) =>
    send(
      () => deletePersonAction(id),
      () => {
        focusHeading(findRow(id));
        router.refresh();
      },
    );

  const formFor = (person: PersonDTO | null) => (
    <div data-form={person?.id ?? NEW}>
      <PersonForm
        person={person}
        // A login can label one person, so leave out the ones already taken.
        members={members.filter((m) => !people.some((p) => p.id !== person?.id && p.userId === m.userId))}
        thisYear={thisYear}
        onDone={() => closeForm(person?.id ?? NEW)}
      />
    </div>
  );

  return (
    <div id="people" ref={cardRef} className="card mb-5 scroll-mt-20 p-4">
      <h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold">
        People
      </h2>
      <p className="mt-1 text-xs text-muted">
        One plan for the whole household. Anyone who can view this page sees these details.
      </p>

      <div className="mt-4 space-y-5 divide-y divide-line *:not-last:pb-5">
        {people.map((p) => (
          <section key={p.id} data-row={p.id}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium">
                <span className="truncate">{p.name}</span>
                {p.isViewer && (
                  <span className="rounded border border-line px-1.5 py-0.5 text-xs text-muted">You</span>
                )}
              </h3>
              {canManage && !isOpen(p.id) && (
                <div className="flex items-center gap-2">
                  {people.length > 1 &&
                    (itemsOf(p.id).length > 0 ? (
                      // Matches ConfirmDeleteButton, which has no room to say what else goes.
                      <button
                        type="button"
                        className="btn-ghost h-7 w-7 shrink-0 p-0! text-muted hover:text-expense"
                        title="Delete"
                        aria-label={`Delete ${labels.get(p.id)}`}
                        onClick={(e) => {
                          // Safari doesn't focus a clicked button, and the dialog hands focus back here.
                          e.currentTarget.focus();
                          setDeleting(p);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    ) : (
                      <ConfirmDeleteButton onConfirm={() => remove(p.id)} label={labels.get(p.id)!} size="sm" />
                    ))}
                  <button
                    type="button"
                    className="btn-ghost text-xs"
                    aria-label={`Edit ${labels.get(p.id)}`}
                    data-opens={p.id}
                    onClick={() => openForm(p.id)}
                  >
                    Edit
                  </button>
                </div>
              )}
            </div>
            {isOpen(p.id) ? formFor(p) : <PersonSummary person={p} members={members} />}
          </section>
        ))}
        {isOpen(NEW) && (
          <section>
            <h3 className="mb-3 text-sm font-medium">New person</h3>
            {people.length === 1 && filingStatus === "SINGLE" && (
              <p className="mb-3 text-xs text-muted">
                Adding a second person changes the filing status to married filing jointly. You can change it back
                under Plan settings.
              </p>
            )}
            {formFor(null)}
          </section>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-expense">
          {error}
        </p>
      )}
      {canManage && !isOpen(NEW) && (
        <button
          type="button"
          className="btn-ghost mt-4 text-xs"
          data-opens={NEW}
          onClick={() => openForm(NEW)}
        >
          Add a person
        </button>
      )}
      {deleting && (
        <Modal open onClose={stopDeleting} title={`Delete ${deleting.name}?`} widthClass="max-w-md">
          <div className="space-y-2 text-sm">
            <p>Their income and costs with dates are deleted too:</p>
            <ul className="list-disc pl-5">
              {itemsOf(deleting.id).map((item) => (
                <li key={item.id} className="wrap-anywhere">
                  {item.name}
                </li>
              ))}
            </ul>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={stopDeleting}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-danger"
              onClick={() => {
                stopDeleting();
                void remove(deleting.id);
              }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function PersonSummary({ person: p, members }: { person: PersonDTO; members: Members }) {
  const login = members.find((m) => m.userId === p.userId);
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      <SummaryItem label="Birth year" value={String(p.birthYear)} />
      <SummaryItem label="Retires at" value={String(p.retireAge)} />
      <SummaryItem label="Salary" value={formatUSDWhole(p.salary)} />
      <SummaryItem label="Raises above inflation" value={`${p.salaryGrowthRate}%`} />
      <SummaryItem label="Social Security" value={`${formatUSDWhole(p.ssMonthlyAtFra)}/mo`} />
      <SummaryItem label="Claims at" value={String(p.claimAge)} />
      {p.ssStopWorkAge !== null && p.ssStopWorkMonthly !== null && (
        <SummaryItem
          label={`If work stops at ${p.ssStopWorkAge}`}
          value={`${formatUSDWhole(p.ssStopWorkMonthly)}/mo`}
        />
      )}
      <SummaryItem label="Healthcare before 65" value={`${formatUSDWhole(p.healthcarePre65)}/yr`} />
      <SummaryItem label="Healthcare from 65" value={`${formatUSDWhole(p.healthcareFrom65)}/yr`} />
      {p.hsaFamily && <SummaryItem label="HSA coverage" value="Family" />}
      {login && <SummaryItem label="Moolah login" value={login.name} />}
    </dl>
  );
}

const textOf = (value: number | null | undefined) => (value == null ? "" : String(value));
const orNull = (value: string) => (value.trim() === "" ? null : value);

function PersonForm({
  person,
  members,
  thisYear,
  onDone,
}: {
  person: PersonDTO | null;
  members: Members;
  thisYear: number;
  onDone: () => void;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState({
    name: person?.name ?? "",
    // Someone who left the household can't be saved as a login again.
    userId: members.some((m) => m.userId === person?.userId) ? (person?.userId ?? "") : "",
    birthYear: textOf(person?.birthYear),
    retireAge: textOf(person?.retireAge ?? 65),
    salary: textOf(person?.salary),
    salaryGrowthRate: textOf(person?.salaryGrowthRate ?? 0),
    ssMonthlyAtFra: textOf(person?.ssMonthlyAtFra),
    ssStopWorkAge: textOf(person?.ssStopWorkAge),
    ssStopWorkMonthly: textOf(person?.ssStopWorkMonthly),
    claimAge: textOf(person?.claimAge ?? PLAN_DEFAULTS.claimAge),
    healthcarePre65: textOf(person?.healthcarePre65 ?? PLAN_DEFAULTS.healthcarePre65),
    healthcareFrom65: textOf(person?.healthcareFrom65 ?? PLAN_DEFAULTS.healthcareFrom65),
    hsaFamily: person?.hsaFamily ?? false,
  });
  const { busy, error, send } = useRequest();

  const change =
    <K extends keyof typeof draft>(key: K) =>
    (value: (typeof draft)[K]) =>
      setDraft((prev) => withEstimate(prev, { [key]: value } as Partial<typeof draft>, thisYear));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    await send(
      () =>
        savePersonAction(person?.id ?? null, {
          ...draft,
          userId: orNull(draft.userId),
          ssStopWorkAge: orNull(draft.ssStopWorkAge),
          ssStopWorkMonthly: orNull(draft.ssStopWorkMonthly),
        }),
      () => {
        onDone();
        router.refresh();
      },
    );
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <InputField type="text" label="Name" value={draft.name} onChange={change("name")} />
        <Field label="Moolah login (optional)">
          <select className="input" value={draft.userId} onChange={(e) => change("userId")(e.target.value)}>
            <option value="">No login</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <InputField type="number" label="Birth year" value={draft.birthYear} onChange={change("birthYear")} />
        <InputField type="number" label="Retirement age" value={draft.retireAge} onChange={change("retireAge")} />
        <InputField
          type="money"
          label="Yearly salary"
          hint="Before tax. Enter 0 for someone who isn't earning."
          value={draft.salary}
          onChange={change("salary")}
        />
        <InputField
          type="number"
          label="Raises above inflation (%)"
          hint="0 means pay only keeps up with prices."
          value={draft.salaryGrowthRate}
          onChange={change("salaryGrowthRate")}
        />
      </div>

      <fieldset className="border-t border-line pt-3">
        <legend className="float-left mb-3 w-full text-xs font-semibold uppercase tracking-wide text-muted">
          Social Security
        </legend>
        <div className="clear-both grid gap-3 sm:grid-cols-2">
          <SocialSecurityField
            label="Monthly benefit at full retirement age"
            fields={draft}
            thisYear={thisYear}
            onChange={change("ssMonthlyAtFra")}
          />
          <InputField
            type="number"
            label="Claiming age (62 to 70)"
            value={draft.claimAge}
            onChange={change("claimAge")}
          />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span>If you stopped working at age</span>
          <span className="flex items-center gap-0.5">
            <input
              type="number"
              className="input w-20!"
              aria-label="Age you stop working (optional)"
              value={draft.ssStopWorkAge}
              onChange={(e) => change("ssStopWorkAge")(e.target.value)}
            />
            ,
          </span>
          <span>SSA says</span>
          <input
            type="text"
            inputMode="decimal"
            className="input w-28!"
            aria-label="Monthly benefit if you stop working then (optional)"
            value={draft.ssStopWorkMonthly}
            onChange={(e) => change("ssStopWorkMonthly")(e.target.value)}
          />
          <span>a month</span>
          <span className="text-xs text-muted">(optional)</span>
        </div>
      </fieldset>

      <fieldset className="border-t border-line pt-3">
        <legend className="float-left mb-3 w-full text-xs font-semibold uppercase tracking-wide text-muted">
          Healthcare
        </legend>
        <div className="clear-both grid gap-3 sm:grid-cols-2">
          <InputField
            type="money"
            label="Before 65, per year"
            hint="Full price, without subsidies. Lower retirement income can cut this a lot."
            value={draft.healthcarePre65}
            onChange={change("healthcarePre65")}
          />
          <InputField
            type="money"
            label="From 65, per year"
            hint="Medicare premiums and out-of-pocket costs. Leaves out long-term care."
            value={draft.healthcareFrom65}
            onChange={change("healthcareFrom65")}
          />
        </div>
        <div className="mt-3">
          <CheckboxField
            label="Has family coverage for an HSA"
            checked={draft.hsaFamily}
            onChange={change("hsaFamily")}
          />
        </div>
      </fieldset>

      <FormButtons error={error} busy={busy} onCancel={onDone} />
    </form>
  );
}
