"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { deleteScenarioAction } from "@/actions/retirement-scenarios";
import ConfirmDeleteButton from "@/components/ConfirmDeleteButton";
import type { ScenarioDTO } from "@/lib/queries/retirement-plan";
import { agesIn, answerPlan, type PlanAnswer } from "@/lib/retirement-plan/answer";
import { applyOverrides, pruneOverrides } from "@/lib/retirement-plan/scenario";
import type { SimInput } from "@/lib/retirement-plan/types";
import { agesText, headline } from "./answer-copy";
import { useCardForms, useRequest } from "./card-forms";

/** How long to calculate before letting the page respond again. */
const TURN_MS = 40;

function safeYear(plan: SimInput, { state }: PlanAnswer): number | null {
  if (state.kind === "safe") return state.year;
  return state.kind === "now" ? plan.startYear : null;
}

function resultText(plan: SimInput, answer: PlanAnswer): string {
  const year = safeYear(plan, answer);
  if (year !== null) return `${year}, ${agesText(agesIn(plan, year).map((p) => p.age))}`;
  if (answer.state.kind === "none") {
    // The search stops when the youngest is 75, but runs on to a later planned year.
    const searchedTo = agesIn(plan, answer.years.at(-1)!.year).map((p) => p.age);
    return `Not by ${Math.min(...searchedTo)}`;
  }
  return headline(answer.state, plan.people.length, plan.planToAge);
}

/** Null when either side has no safe year to compare. */
function differenceText(plan: SimInput, planAnswer: PlanAnswer, answer: PlanAnswer): string | null {
  const planYear = safeYear(plan, planAnswer);
  const year = safeYear(plan, answer);
  if (planYear === null || year === null) return null;
  const years = Math.abs(year - planYear);
  if (years === 0) return "Same year as your plan";
  return `${years} ${years === 1 ? "year" : "years"} ${year < planYear ? "sooner" : "later"} than your plan`;
}

/**
 * Each scenario with its answer, or null until that has been worked out. A full
 * list takes about a second, so it waits for the first paint and goes in short turns.
 */
function useComparisons(plan: SimInput, planAnswer: PlanAnswer, scenarios: ScenarioDTO[]) {
  // Keyed by what goes into the calculation, so a refresh redoes only what changed.
  const [answers, setAnswers] = useState<ReadonlyMap<string, PlanAnswer>>(new Map());

  const rows = useMemo(
    () =>
      scenarios.map((saved) => {
        const overrides = pruneOverrides(plan, saved.overrides);
        const tried = applyOverrides(plan, overrides);
        return {
          scenario: { ...saved, overrides },
          tried,
          key: JSON.stringify(tried),
          matchesPlan: Object.keys(overrides).length === 0,
        };
      }),
    [plan, scenarios],
  );

  useEffect(() => {
    const waiting = rows.filter((row) => !row.matchesPlan && !answers.has(row.key));
    if (waiting.length === 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      // A frame callback runs just before painting, so the work goes after it.
      timer = setTimeout(() => {
        const started = performance.now();
        const next = new Map(answers);
        for (const { key, tried } of waiting) {
          if (!next.has(key)) next.set(key, answerPlan(tried));
          if (performance.now() - started >= TURN_MS) break;
        }
        setAnswers(next);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [rows, answers]);

  return rows.map(({ scenario, key, matchesPlan }) => ({
    scenario,
    answer: matchesPlan ? planAnswer : (answers.get(key) ?? null),
  }));
}

/** Saved scenarios against the plan. `answer` is the plan's own, whatever is being tried. */
export function ScenarioList({
  plan,
  answer: planAnswer,
  scenarios,
  openId,
  canManage,
  onOpen,
  onDeleted,
}: {
  plan: SimInput;
  answer: PlanAnswer;
  scenarios: ScenarioDTO[];
  openId: string | null;
  canManage: boolean;
  /** Gets the scenario holding only what still differs from the plan. */
  onOpen: (scenario: ScenarioDTO) => void;
  onDeleted: (id: string) => void;
}) {
  const router = useRouter();
  const headingId = useId();
  const { cardRef, headingRef, focusHeading, findRow } = useCardForms();
  const { error, send } = useRequest();
  const comparisons = useComparisons(plan, planAnswer, scenarios);

  if (scenarios.length === 0 && !canManage) return null;

  const remove = (id: string) => {
    const row = findRow(id);
    return send(
      () => deleteScenarioAction(id),
      () => {
        focusHeading(row);
        onDeleted(id);
        router.refresh();
      },
      () => router.refresh(),
    );
  };

  return (
    <section aria-labelledby={headingId} className="card mb-5 p-4">
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-sm font-semibold">
        Saved scenarios
      </h2>
      {comparisons.length === 0 ? (
        <p className="mt-1 text-sm text-muted">None saved yet. Try a scenario, then save it to compare it here.</p>
      ) : (
        <div ref={cardRef}>
          <p className="mt-0.5 text-xs text-muted">Your plan: {resultText(plan, planAnswer)}.</p>
          <ul className="mt-2 divide-y divide-line">
            {comparisons.map(({ scenario, answer }) => (
              <ScenarioRow
                key={scenario.id}
                id={scenario.id}
                name={scenario.name}
                result={answer && resultText(plan, answer)}
                difference={answer && differenceText(plan, planAnswer, answer)}
                open={scenario.id === openId}
                onOpen={() => onOpen(scenario)}
                onDelete={canManage ? () => remove(scenario.id) : null}
              />
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-expense">
          {error}
        </p>
      )}
    </section>
  );
}

function ScenarioRow({
  id,
  name,
  result,
  difference,
  open,
  onOpen,
  onDelete,
}: {
  id: string;
  name: string;
  /** Null while it is being worked out. */
  result: string | null;
  difference: string | null;
  open: boolean;
  onOpen: () => void;
  onDelete: (() => void) | null;
}) {
  const resultId = useId();
  return (
    <li
      data-row={id}
      className={`relative -mx-2 flex items-center gap-2 px-2 py-3 hover:bg-surface2 ${open ? "bg-surface2" : ""}`}
    >
      <div className="min-w-0 flex-1">
        {/* The button covers the whole row, while its name stays just the scenario's. */}
        <button
          type="button"
          className="text-left text-sm font-medium wrap-anywhere after:absolute after:inset-0"
          aria-current={open || undefined}
          aria-describedby={resultId}
          onClick={onOpen}
        >
          {name}
        </button>
        <div id={resultId} className="mt-0.5 flex flex-wrap gap-x-3 text-sm">
          {result === null ? (
            <span className="text-muted">Working it out...</span>
          ) : (
            <>
              <span className="tabular-nums">{result}</span>{" "}
              {difference && <span className="text-muted">{difference}</span>}
            </>
          )}
        </div>
      </div>
      {onDelete && (
        <div className="relative z-10">
          <ConfirmDeleteButton onConfirm={onDelete} label={name} size="sm" />
        </div>
      )}
    </li>
  );
}
