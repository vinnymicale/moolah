"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { deleteItemAction, saveItemAction } from "@/actions/retirement-people";
import ConfirmDeleteButton from "@/components/ConfirmDeleteButton";
import { formatUSDWhole } from "@/lib/money";
import type { LoanSuggestion, PersonDTO } from "@/lib/queries/retirement-plan";
import type { ItemEnd, ItemStart, SimItem } from "@/lib/retirement-plan/types";
import { distinctLabels, useCardForms, useRequest } from "./card-forms";
import { CheckboxField, Field, FormButtons, InputField } from "./SettingsFields";

const NEW = "new";
/** The longest name an item can be saved with. Account names can be longer. */
const MAX_NAME = 60;

/** The first year an item counts, or null when it moves with someone's retirement. */
function fixedStartYear(start: ItemStart, person: PersonDTO | undefined): number | null {
  if (start.type === "year") return start.year;
  return start.type === "age" && person ? person.birthYear + start.age : null;
}

function neverApplies(item: SimItem, person: PersonDTO | undefined, thisYear: number): boolean {
  if (item.end.type !== "year") return false;
  let earliest = fixedStartYear(item.start, person);
  // The plan tries earlier retirements, so only a year before all of them is impossible.
  if (earliest === null && person) earliest = Math.min(person.birthYear + person.retireAge, thisYear);
  return earliest !== null && item.end.year < earliest;
}

function lastsOneYear(start: ItemStart, end: ItemEnd, person: PersonDTO | undefined): boolean {
  if (end.type === "years") return end.count === 1;
  return end.type === "year" && end.year === fixedStartYear(start, person);
}

function datesText({ start, end }: SimItem, person: PersonDTO | undefined): string {
  const name = person?.name ?? "someone";
  const from =
    start.type === "year" ? String(start.year) : start.type === "age" ? `when ${name} turns ${start.age}` : `when ${name} retires`;
  if (lastsOneYear(start, end, person)) return `From ${from}, for 1 year.`;
  if (end.type === "never") return `From ${from}, with no end.`;
  return end.type === "year" ? `From ${from} until ${end.year}.` : `From ${from}, for ${end.count} years.`;
}

export function DatedItemsCard({
  items,
  people,
  loanSuggestions,
  thisYear,
  canManage,
}: {
  items: SimItem[];
  people: PersonDTO[];
  loanSuggestions: LoanSuggestion[];
  thisYear: number;
  canManage: boolean;
}) {
  const router = useRouter();
  const { cardRef, headingRef, isOpen, openForm, closeForm, focusHeading, findRow } = useCardForms();
  const { error, send } = useRequest();
  const loanAdded = useRef(false);
  const loans = canManage ? loanSuggestions : [];

  // A loan leaves the list once it is a cost, and the button that had focus goes with it.
  useEffect(() => {
    if (!loanAdded.current) return;
    loanAdded.current = false;
    focusHeading();
  }, [loanSuggestions, focusHeading]);

  const itemLabels = distinctLabels(
    items.map((item) => {
      const person = people.find((p) => p.id === item.personId);
      return {
        id: item.id,
        label: person ? `${item.name} (${person.name})` : item.name,
        detail: `${formatUSDWhole(item.annualAmount)} a year`,
      };
    }),
  );
  const loanLabels = distinctLabels(
    loans.map((loan) => ({
      id: loan.accountId,
      label: loan.name,
      detail: `${formatUSDWhole(loan.annualAmount)} a year`,
    })),
  );

  const remove = (id: string) =>
    send(
      () => deleteItemAction(id),
      () => {
        focusHeading(findRow(id));
        router.refresh();
      },
    );

  const formFor = (key: string, source: { item?: SimItem; loan?: LoanSuggestion }) => (
    <div data-form={key}>
      <ItemForm
        {...source}
        people={people}
        thisYear={thisYear}
        onSaved={() => {
          loanAdded.current = source.loan !== undefined;
        }}
        onDone={() => closeForm(key)}
      />
    </div>
  );

  return (
    <div id="dated-items" ref={cardRef} className="card mb-5 scroll-mt-20 p-4">
      <h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold">
        Income and costs with dates
      </h2>
      <p className="mt-1 text-xs text-muted">
        Money that starts or stops, like a pension, part-time work or a mortgage. It counts from the first
        retirement on, unless it affects savings now.
      </p>

      {items.length > 0 && (
        <ul className="mt-4 space-y-4 divide-y divide-line *:not-last:pb-4">
          {items.map((item) => (
            <li key={item.id} data-row={item.id}>
              {isOpen(item.id) ? (
                formFor(item.id, { item })
              ) : (
                <ItemRow
                  item={item}
                  label={itemLabels.get(item.id)!}
                  person={people.find((p) => p.id === item.personId)}
                  thisYear={thisYear}
                  canManage={canManage}
                  onEdit={() => openForm(item.id)}
                  onDelete={() => remove(item.id)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {items.length === 0 && !canManage && <p className="mt-4 text-sm text-muted">None added.</p>}

      {error && (
        <p role="alert" className="mt-3 text-sm text-expense">
          {error}
        </p>
      )}

      {loans.length > 0 && (
        <section className="mt-4 border-t border-line pt-3">
          <h3 className="text-xs font-semibold text-muted">Loans you can add with an end date</h3>
          {/* The form for adding one says this itself. */}
          {!loans.some((loan) => isOpen(loan.accountId)) && (
            <p className="mt-1 text-xs text-muted">
              If yearly spending includes a loan&apos;s payments, take them out when you add it.
            </p>
          )}
          <ul className="mt-2 space-y-2">
            {loans.map((loan) => (
              <li key={loan.accountId}>
                {isOpen(loan.accountId) ? (
                  formFor(loan.accountId, { loan })
                ) : (
                  <LoanRow
                    loan={loan}
                    label={loanLabels.get(loan.accountId)!}
                    onAdd={() => openForm(loan.accountId)}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {isOpen(NEW) && (
        <section className="mt-4 border-t border-line pt-3">
          <h3 className="mb-3 text-sm font-medium">New income or cost</h3>
          {formFor(NEW, {})}
        </section>
      )}
      {canManage && !isOpen(NEW) && (
        <button
          type="button"
          className="btn-ghost mt-4 text-xs"
          data-opens={NEW}
          onClick={() => openForm(NEW)}
        >
          Add income or a cost
        </button>
      )}
    </div>
  );
}

function ItemRow({
  item,
  label,
  person,
  thisYear,
  canManage,
  onEdit,
  onDelete,
}: {
  item: SimItem;
  /** What buttons call this row, since two people can each have a "Pension". */
  label: string;
  person: PersonDTO | undefined;
  thisYear: number;
  canManage: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const kind = item.kind === "income" ? "Income" : "Cost";
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium wrap-break-word">{item.name}</h3>
          <p className="money mt-0.5 text-sm">{formatUSDWhole(item.annualAmount)} a year</p>
        </div>
        {canManage && (
          <div className="flex items-center gap-2">
            <ConfirmDeleteButton onConfirm={onDelete} label={label} size="sm" />
            <button
              type="button"
              className="btn-ghost text-xs"
              aria-label={`Edit ${label}`}
              data-opens={item.id}
              onClick={onEdit}
            >
              Edit
            </button>
          </div>
        )}
      </div>
      <p className="mt-1 text-xs text-muted">
        {person ? `${kind} for ${person.name}` : kind}. {datesText(item, person)}{" "}
        {item.inflationLinked ? "Keeps up with inflation." : "Doesn't keep up with inflation."}
        {item.affectsSavings && " Affects savings now."}
      </p>
      {neverApplies(item, person, thisYear) && <p className="mt-1 text-xs font-medium">This never applies</p>}
    </>
  );
}

function LoanRow({ loan, label, onAdd }: { loan: LoanSuggestion; label: string; onAdd: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
      <span className="min-w-0 wrap-break-word">
        {loan.name}: {formatUSDWhole(loan.annualAmount)} a year until {loan.endYear}
      </span>
      <button
        type="button"
        className="btn-ghost text-xs"
        aria-label={`Add as a cost: ${label}`}
        data-opens={loan.accountId}
        onClick={onAdd}
      >
        Add as a cost
      </button>
    </div>
  );
}

function ItemForm({
  item,
  loan,
  people,
  thisYear,
  onSaved,
  onDone,
}: {
  item?: SimItem;
  loan?: LoanSuggestion;
  people: PersonDTO[];
  thisYear: number;
  onSaved: () => void;
  onDone: () => void;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState({
    kind: item?.kind ?? (loan ? "cost" : "income"),
    name: item?.name ?? loan?.name ?? "",
    annualAmount: String(item?.annualAmount ?? loan?.annualAmount ?? ""),
    personId: item?.personId ?? "",
    startType: item?.start.type ?? "year",
    startYear: String(item?.start.type === "year" ? item.start.year : thisYear),
    startAge: item?.start.type === "age" ? String(item.start.age) : "",
    endType: item?.end.type ?? (loan ? "year" : "never"),
    endYear: item?.end.type === "year" ? String(item.end.year) : String(loan?.endYear ?? ""),
    endCount: item?.end.type === "years" ? String(item.end.count) : "",
    // Loan payments are fixed when the loan is taken out.
    inflationLinked: item?.inflationLinked ?? !loan,
  });
  const wasOneYear =
    item !== undefined && lastsOneYear(item.start, item.end, people.find((p) => p.id === item.personId));
  // Null until someone decides, so passing through "1" on the way to "12" doesn't leave it ticked.
  const [savingsChoice, setSavingsChoice] = useState<boolean | null>(wasOneYear ? item.affectsSavings : null);
  const { busy, error, send } = useRequest();

  const change =
    <K extends keyof typeof draft>(key: K) =>
    (value: (typeof draft)[K]) =>
      setDraft((prev) => ({ ...prev, [key]: value }));

  const oneYear = lastsOneYear(
    draft.startType === "year"
      ? { type: "year", year: Number(draft.startYear) }
      : draft.startType === "age"
        ? { type: "age", age: Number(draft.startAge) }
        : { type: "retirement" },
    draft.endType === "year"
      ? { type: "year", year: Number(draft.endYear) }
      : draft.endType === "years"
        ? { type: "years", count: Number(draft.endCount) }
        : { type: "never" },
    people.find((p) => p.id === draft.personId),
  );
  const affectsSavings =
    savingsChoice ?? ((draft.kind === "income" && oneYear) || (item?.affectsSavings ?? false));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    await send(
      () =>
        saveItemAction(item?.id ?? null, {
          kind: draft.kind,
          name: draft.name,
          annualAmount: draft.annualAmount,
          personId: draft.personId || null,
          start:
            draft.startType === "year"
              ? { type: "year", year: draft.startYear }
              : draft.startType === "age"
                ? { type: "age", age: draft.startAge }
                : { type: "retirement" },
          end:
            draft.endType === "year"
              ? { type: "year", year: draft.endYear }
              : draft.endType === "years"
                ? { type: "years", count: draft.endCount }
                : { type: "never" },
          inflationLinked: draft.inflationLinked,
          affectsSavings,
        }),
      () => {
        onSaved();
        onDone();
        router.refresh();
      },
    );
  }

  return (
    <form onSubmit={save} className="space-y-4">
      {loan && (
        <p className="text-xs text-muted">
          If yearly spending includes these payments, take them out there, or they&apos;ll be counted twice.
        </p>
      )}
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <Field label="Income or cost">
          <select
            className="input"
            value={draft.kind}
            onChange={(e) => change("kind")(e.target.value as SimItem["kind"])}
          >
            <option value="income">Income</option>
            <option value="cost">Cost</option>
          </select>
        </Field>
        {loan && loan.name.length <= MAX_NAME ? (
          // A loan stops being offered once an item has its name, so it can't be changed here.
          <div>
            <span className="label">Name</span>
            <p className="text-sm font-medium wrap-break-word">{loan.name}</p>
            <p className="mt-1 text-xs text-muted">Matches the loan&apos;s name in Accounts.</p>
          </div>
        ) : (
          <InputField type="text" label="Name" value={draft.name} onChange={change("name")} />
        )}
        <InputField
          type="money"
          label="Yearly amount"
          hint="In today's dollars."
          value={draft.annualAmount}
          onChange={change("annualAmount")}
        />
        <Field label="Person">
          <select className="input" value={draft.personId} onChange={(e) => change("personId")(e.target.value)}>
            {draft.startType === "year" ? (
              <option value="">The household</option>
            ) : (
              draft.personId === "" && <option value="">Choose a person</option>
            )}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Starts">
          <select
            className="input"
            value={draft.startType}
            onChange={(e) => change("startType")(e.target.value as ItemStart["type"])}
          >
            <option value="year">In a year</option>
            <option value="age">At a person&apos;s age</option>
            <option value="retirement">When a person retires</option>
          </select>
        </Field>
        {draft.startType === "year" && (
          <InputField type="number" label="First year" value={draft.startYear} onChange={change("startYear")} />
        )}
        {draft.startType === "age" && (
          <InputField type="number" label="Starting age" value={draft.startAge} onChange={change("startAge")} />
        )}
        <div className="sm:col-start-1">
          <Field label="Ends">
            <select
              className="input"
              value={draft.endType}
              onChange={(e) => change("endType")(e.target.value as ItemEnd["type"])}
            >
              <option value="never">Never</option>
              <option value="year">In a year</option>
              <option value="years">After a number of years</option>
            </select>
          </Field>
        </div>
        {draft.endType === "year" && (
          <InputField
            type="number"
            label="Last year"
            hint="This year is included."
            value={draft.endYear}
            onChange={change("endYear")}
          />
        )}
        {draft.endType === "years" && (
          <InputField type="number" label="Number of years" value={draft.endCount} onChange={change("endCount")} />
        )}
      </div>

      <div className="space-y-2">
        <CheckboxField
          label="Keeps up with inflation"
          checked={draft.inflationLinked}
          onChange={change("inflationLinked")}
        />
        <CheckboxField label="Affects savings now" checked={affectsSavings} onChange={setSavingsChoice} />
        <p className="text-xs text-muted">
          Tick this if it changes what you save while everyone is still working. Otherwise pay is assumed to
          cover it.
        </p>
      </div>

      <FormButtons error={error} busy={busy} onCancel={onDone} />
    </form>
  );
}
