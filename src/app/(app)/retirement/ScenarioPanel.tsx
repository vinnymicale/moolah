"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { saveScenarioAction } from "@/actions/retirement-scenarios";
import { formatUSD, formatUSDWhole, normalizeMoneyString } from "@/lib/money";
import type { ScenarioDTO } from "@/lib/queries/retirement-plan";
import { applyOverrides, pruneOverrides, type ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { retirementYears } from "@/lib/retirement-plan/simulate";
import { SS_CUT_PRESET, type SimInput, type SimPerson } from "@/lib/retirement-plan/types";
import { useRequest } from "./card-forms";
import { CheckboxField, Field } from "./SettingsFields";

const LAST_CUT_YEAR = 2100;

export type OpenScenario = Pick<ScenarioDTO, "id" | "name" | "updatedAt">;

interface Range {
  min: number;
  max: number;
  step: number;
}

/** Reaches the given values in whole steps, so the slider's other stops stay round numbers. */
function widen({ min, max, step }: Range, ...values: number[]): Range {
  const low = Math.min(min, ...values);
  const high = Math.max(max, ...values);
  const lowStop = min - Math.ceil((min - low) / step) * step;
  return {
    // A positive amount mustn't open the way to zero, which would mean "not entered".
    min: lowStop <= 0 && low > 0 ? low : lowStop,
    max: max + Math.ceil((high - max) / step) * step,
    step,
  };
}

const dollars = (value: number) => (Number.isInteger(value) ? formatUSDWhole(value) : formatUSD(value));
const percent = (value: number) => `${value}%`;

function parse(text: string): number | null {
  return normalizeMoneyString(text.replace(/%\s*$/, ""));
}

interface NumberFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  whole?: boolean;
  disabled?: boolean;
  hint?: string;
}

/** Reports only valid numbers. What's typed stays put until focus leaves, then the last valid value returns. */
function NumberField({ label, value, min, max, onChange, format = String, whole, disabled, hint }: NumberFieldProps) {
  const noteId = useId();
  const [draft, setDraft] = useState<string | null>(null);

  const accepts = (n: number | null): n is number =>
    n !== null && n >= min && n <= max && (!whole || Number.isInteger(n));
  const invalid = draft !== null && !accepts(parse(draft));
  const note = invalid ? `Enter ${whole ? "a whole number, " : ""}${format(min)} to ${format(max)}.` : hint;

  function change(text: string) {
    setDraft(text);
    const n = parse(text);
    if (accepts(n) && n !== value) onChange(n);
  }

  return (
    <div>
      <Field label={label}>
        <input
          type="text"
          // The iPhone decimal keypad has no minus sign.
          inputMode={min < 0 ? undefined : "decimal"}
          className="input disabled:opacity-50"
          value={draft ?? format(value)}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={note ? noteId : undefined}
          onChange={(e) => change(e.target.value)}
          onBlur={() => setDraft(null)}
        />
      </Field>
      {note && (
        <p id={noteId} className="mt-1 text-xs text-muted">
          {note}
        </p>
      )}
    </div>
  );
}

function SliderField({ range, ...field }: Omit<NumberFieldProps, "min" | "max"> & { range: Range }) {
  const { label, value, onChange, format = String, disabled } = field;
  return (
    <div>
      <NumberField {...field} min={range.min} max={range.max} />
      <input
        type="range"
        className="mt-2 block w-full accent-brand disabled:opacity-50"
        aria-label={label}
        aria-valuetext={format(value)}
        {...range}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-4">
      <legend className="mb-2 text-sm font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

/** Saves what is being tried, over the open scenario or as another one. */
function SaveForm({
  plan,
  overrides,
  open,
  onSaved,
}: {
  plan: SimInput;
  overrides: ScenarioOverrides;
  open: OpenScenario | null;
  onSaved: (saved: OpenScenario, overrides: ScenarioOverrides) => void;
}) {
  const router = useRouter();
  const { busy, error, send } = useRequest();
  /** Null shows the open scenario's own name. */
  const [draft, setDraft] = useState<string | null>(null);
  /** Says how the last save went, for as long as what it saved is still what's here. */
  const [last, setLast] = useState<{ name: string; overrides: ScenarioOverrides; note: string } | null>(null);
  const name = draft ?? open?.name ?? "";
  const note = last?.name === name.trim() && last.overrides === overrides ? last.note : null;

  function save(replacing: OpenScenario | null) {
    const saving = { name: name.trim(), overrides };
    // The server refuses ids of people and items that have since been deleted.
    const pruned = pruneOverrides(plan, overrides);
    return send(
      () =>
        saveScenarioAction(replacing && { id: replacing.id, updatedAt: replacing.updatedAt }, {
          name: saving.name,
          overrides: pruned,
        }),
      (version) => {
        setLast({ ...saving, note: version ? "Saved." : "This is a demo, so nothing is saved." });
        if (!version) return;
        setDraft((now) => (now === draft ? null : now));
        onSaved({ ...version, name: saving.name }, pruned);
        router.refresh();
      },
      () => router.refresh(),
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save(open);
      }}
    >
      <div className="flex gap-2">
        <input
          type="text"
          className="input min-w-0 flex-1"
          aria-label="Scenario name"
          placeholder="Scenario name"
          maxLength={60}
          value={name}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="btn-ghost shrink-0" disabled={busy}>
          {busy ? "Saving..." : "Save"}
        </button>
        {open && (
          <button type="button" className="btn-ghost shrink-0" disabled={busy} onClick={() => void save(null)}>
            Save as new
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-expense">
          {error}
        </p>
      )}
      <p role="status" className="text-xs text-muted not-empty:mt-1">
        {note}
      </p>
    </form>
  );
}

/**
 * Controls for trying changes against the plan. It never holds the scenario
 * itself: `overrides` come in, and `onChange` gets only what differs from the plan.
 */
export function ScenarioPanel({
  plan,
  overrides,
  onChange,
  onClose,
  saved,
  open,
  start,
  onOpen,
  onReset,
  canManage,
  onSaved,
  onApply,
  applyRef,
}: {
  plan: SimInput;
  overrides: ScenarioOverrides;
  onChange: (overrides: ScenarioOverrides) => void;
  onClose: () => void;
  saved: ScenarioDTO[];
  /** The saved scenario these changes started from, which Save writes over. */
  open: OpenScenario | null;
  /** Goes up with each new starting point, which drops anything half done in here. */
  start: number;
  /** Asks to start from a saved scenario, or from the plan for null. It may be turned down. */
  onOpen: (scenario: ScenarioDTO | null) => void;
  onReset: () => void;
  canManage: boolean;
  onSaved: (saved: OpenScenario, overrides: ScenarioOverrides) => void;
  onApply: () => void;
  applyRef?: React.Ref<HTMLButtonElement>;
}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** Dragging the cut to 0% would otherwise pull the slider out from under the pointer. */
  const [cutHeldAt, setCutHeldAt] = useState<number | null>(null);

  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Something open on top takes Escape for itself. It may already have closed and gone,
      // or be about to hear of the key after this.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (!document.querySelector('[aria-modal="true"], [data-takes-escape]')) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const scenario = applyOverrides(plan, overrides);
  const stopped = scenario.stopContributing;
  // Judged on the plan, like the ages below. People at home aren't in the map.
  const anyoneWorks = [...retirementYears(plan, 0).values()].some((year) => year > plan.startYear);
  const cutOn = scenario.ssCutPercent > 0 || cutHeldAt === start;

  const change = (next: ScenarioOverrides) => onChange(pruneOverrides(plan, { ...overrides, ...next }));

  function changePerson(id: string, next: Partial<Pick<SimPerson, "retireAge" | "claimAge" | "healthcarePre65">>) {
    change({ people: { ...overrides.people, [id]: { ...overrides.people?.[id], ...next } } });
  }

  function switchCut(on: boolean) {
    setCutHeldAt(null);
    if (!on) change({ ssCutPercent: 0, ssCutStartYear: undefined });
    else if (plan.ssCutPercent > 0) change({ ssCutPercent: undefined, ssCutStartYear: undefined });
    else change({ ssCutPercent: SS_CUT_PRESET.percent, ssCutStartYear: SS_CUT_PRESET.startYear });
  }

  return (
    <aside
      aria-labelledby={headingId}
      // The page makes room for whatever carries this. On a very short screen, like a phone
      // on its side, the whole panel scrolls, or the header and footer would leave no controls.
      data-scenario-panel
      className="fixed inset-x-0 bottom-0 z-50 flex max-h-[55vh] flex-col rounded-t-2xl [@media(height<32rem)]:overflow-y-auto border-t border-line bg-surface shadow-overlay lg:left-auto lg:top-0 lg:max-h-none lg:w-96 lg:rounded-none lg:border-l lg:border-t-0"
    >
      <div className="border-b border-line px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-none">
            Try a scenario
          </h2>
          <button type="button" onClick={onClose} className="btn-ghost h-8 w-8 p-0!" aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <p className="mt-1 text-sm text-muted">Trying a scenario. Your plan hasn&apos;t changed.</p>
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 py-4 [@media(height<32rem)]:flex-none [@media(height<32rem)]:overflow-visible">
        {saved.length > 0 && (
          <Field label="Start from">
            <select
              className="input"
              // A scenario just saved isn't in the list until the page refreshes.
              value={saved.some((s) => s.id === open?.id) ? open?.id : ""}
              onChange={(e) => onOpen(saved.find((s) => s.id === e.target.value) ?? null)}
            >
              <option value="">Current plan</option>
              {saved.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
        )}

        {anyoneWorks && (
          <button
            type="button"
            className={stopped ? "btn-primary" : "btn-ghost"}
            aria-pressed={stopped}
            onClick={() => change({ stopContributing: !stopped })}
          >
            Stop contributing today
          </button>
        )}

        {plan.people.map((person, index) => {
          const tried = scenario.people[index];
          const age = plan.startYear - person.birthYear;
          // Judged on the plan, so the control stays when the scenario retires them today.
          const canMoveRetirement = person.salary > 0 && person.retireAge > age;
          const canMoveClaiming = person.claimAge > age;
          const paysBefore65 = age < 65;
          if (!canMoveRetirement && !canMoveClaiming && !paysBefore65) return null;
          return (
            <Group key={person.id} title={person.name}>
              {canMoveRetirement && (
                <SliderField
                  label="Retirement age"
                  value={tried.retireAge}
                  // Scenarios can't hold an age under 30.
                  range={widen({ min: Math.min(75, Math.max(30, age)), max: 75, step: 1 }, person.retireAge, tried.retireAge)}
                  whole
                  onChange={(retireAge) => changePerson(person.id, { retireAge })}
                />
              )}
              {canMoveClaiming && (
                <SliderField
                  label="Social Security claiming age"
                  value={tried.claimAge}
                  range={{ min: Math.max(62, age), max: 70, step: 1 }}
                  whole
                  onChange={(claimAge) => changePerson(person.id, { claimAge })}
                />
              )}
              {paysBefore65 && (
                <SliderField
                  label="Healthcare before 65, per year"
                  value={tried.healthcarePre65}
                  range={widen({ min: 0, max: 40_000, step: 500 }, person.healthcarePre65, tried.healthcarePre65)}
                  format={dollars}
                  onChange={(healthcarePre65) => changePerson(person.id, { healthcarePre65 })}
                />
              )}
            </Group>
          );
        })}

        <Group title="Household">
          {anyoneWorks && (
            <SliderField
              label="Extra saved per month"
              value={scenario.extraMonthlySavings}
              range={widen({ min: -5_000, max: 10_000, step: 50 }, plan.extraMonthlySavings, scenario.extraMonthlySavings)}
              format={dollars}
              disabled={stopped}
              hint={stopped ? "Not used while contributions are stopped." : undefined}
              onChange={(extraMonthlySavings) => change({ extraMonthlySavings })}
            />
          )}
          <SliderField
            label="Yearly spending"
            value={scenario.annualSpending}
            range={widen({ min: 10_000, max: 300_000, step: 1_000 }, plan.annualSpending, scenario.annualSpending)}
            format={dollars}
            onChange={(annualSpending) => change({ annualSpending })}
          />
          <SliderField
            label="Expected return"
            value={scenario.expectedReturn}
            range={widen({ min: 1, max: 12, step: 0.5 }, plan.expectedReturn, scenario.expectedReturn)}
            format={percent}
            onChange={(expectedReturn) => change({ expectedReturn })}
          />
          <CheckboxField label="Cut Social Security" checked={cutOn} onChange={switchCut} />
          {cutOn && (
            <>
              <SliderField
                label="Cut"
                value={scenario.ssCutPercent}
                range={{ min: 0, max: 100, step: 1 }}
                format={percent}
                onChange={(ssCutPercent) => {
                  setCutHeldAt(start);
                  // At 0% the year is dropped, and the plan's own may be long past.
                  const startsAgain = plan.ssCutPercent === 0 && scenario.ssCutPercent === 0;
                  change({ ssCutPercent, ...(startsAgain && { ssCutStartYear: SS_CUT_PRESET.startYear }) });
                }}
              />
              <NumberField
                label="First year of the cut"
                value={scenario.ssCutStartYear}
                min={Math.min(plan.startYear, plan.ssCutStartYear, scenario.ssCutStartYear)}
                max={LAST_CUT_YEAR}
                whole
                disabled={scenario.ssCutPercent === 0}
                onChange={(ssCutStartYear) => change({ ssCutStartYear })}
              />
            </>
          )}
        </Group>

        {plan.items.length > 0 && (
          <Group title="Dated income and costs">
            {scenario.items.map((item) => (
              <CheckboxField
                key={item.id}
                label={item.name}
                checked={item.enabled}
                onChange={(enabled) => change({ items: { ...overrides.items, [item.id]: enabled } })}
              />
            ))}
          </Group>
        )}
      </div>

      <div className="space-y-2 border-t border-line px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        {canManage && <SaveForm key={start} plan={plan} overrides={overrides} open={open} onSaved={onSaved} />}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost" onClick={onReset}>
            Reset
          </button>
          {canManage && (
            <button ref={applyRef} type="button" className="btn-primary" onClick={onApply}>
              Make this the plan
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
