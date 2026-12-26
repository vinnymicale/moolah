"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { formatUSDWhole } from "@/lib/money";
import type { RetirementPlanView, ScenarioDTO } from "@/lib/queries/retirement-plan";
import { answerPlan, type PlanAnswer } from "@/lib/retirement-plan/answer";
import { earlyAccessGap } from "@/lib/retirement-plan/early-access";
import { applyOverrides, pruneOverrides, type ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { simulateBands } from "@/lib/retirement-plan/simulate";
import type { SimInput } from "@/lib/retirement-plan/types";
import { AnswerHeader, ScenarioLabel } from "./AnswerHeader";
import { planLine, shownRetirement } from "./answer-copy";
import { ApplyScenarioDialog } from "./ApplyScenarioDialog";
import { BalanceChart } from "./BalanceChart";
import { ScenarioList } from "./ScenarioList";
import { ScenarioPanel, type OpenScenario } from "./ScenarioPanel";
import { Timeline } from "./Timeline";
import { YearStrip } from "./YearStrip";

export function PlanTab({ view, canManage }: { view: RetirementPlanView; canManage: boolean }) {
  const { input, answer } = view;
  if (!input || !answer) return null;
  return <Plan view={view} input={input} answer={answer} canManage={canManage} />;
}

/**
 * What the page is showing: the plan, or the plan with a scenario's changes.
 * `overrides` is null when no scenario is open. With nothing changed the
 * server's own answer stands.
 */
function useShownPlan(plan: SimInput, planAnswer: PlanAnswer, overrides: ScenarioOverrides | null) {
  return useMemo(() => {
    const changes = overrides && pruneOverrides(plan, overrides);
    if (!changes || Object.keys(changes).length === 0) return { input: plan, answer: planAnswer, changed: false };
    const input = applyOverrides(plan, changes);
    return { input, answer: answerPlan(input), changed: true };
  }, [plan, planAnswer, overrides]);
}

function Plan({
  view,
  input: plan,
  answer: planAnswer,
  canManage,
}: {
  view: RetirementPlanView;
  input: SimInput;
  answer: PlanAnswer;
  canManage: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  /** Kept while the panel is closed, so a stray Escape loses nothing. */
  const [overrides, setOverrides] = useState<ScenarioOverrides>({});
  /** `start` counts each new starting point, so a slow save can tell the panel has moved on. */
  const [origin, setOrigin] = useState<{ start: number; scenario: OpenScenario | null }>({ start: 0, scenario: null });
  /** Counts scenarios opened from the list, each of which gets a fresh panel. */
  const [listOpens, setListOpens] = useState(0);
  const [applying, setApplying] = useState(false);
  // The label waits along with the numbers, so a scenario is never shown as the plan.
  const shownOverrides = useDeferredValue(panelOpen ? overrides : null);
  const isScenario = shownOverrides !== null;
  const { input, answer, changed } = useShownPlan(plan, planAnswer, shownOverrides);

  /** Null shows the answer's own year. */
  const [selectedShift, setSelectedShift] = useState<number | null>(null);

  // A refresh can bring a new answer that no longer covers the year picked.
  const picked = answer.years.find((y) => y.shift === selectedShift) ?? null;
  const pickedShift = picked?.shift ?? null;
  const shown = picked ?? shownRetirement(input, answer);

  // The server's numbers stay until another year is picked, so loading never redraws them.
  const shownShift = shown?.shift ?? null;
  const usesServer = shownShift === null || (pickedShift === null && !changed);
  const { bands, earlyAccess } = useMemo(
    () =>
      usesServer
        ? { bands: view.bands, earlyAccess: view.earlyAccess }
        : {
            bands: simulateBands(input, shownShift),
            earlyAccess: earlyAccessGap(input, view.accessAccounts, shownShift),
          },
    [input, usesServer, shownShift, view.accessAccounts, view.bands, view.earlyAccess],
  );

  // On a phone the panel covers the bottom of the screen, so bring the answer above it.
  useEffect(() => {
    if (panelOpen && window.matchMedia?.("(width < 64rem)").matches) {
      triggerRef.current?.closest("section")?.scrollIntoView();
    }
  }, [panelOpen, listOpens]);

  // A picked year is counted from the planned one, which a scenario can move.
  const changeScenario = (next: ScenarioOverrides) => {
    setSelectedShift(null);
    setOverrides(next);
  };
  const startFrom = (scenario: ScenarioDTO | null) => {
    changeScenario(scenario ? pruneOverrides(plan, scenario.overrides) : {});
    setOrigin(({ start }) => ({ start: start + 1, scenario }));
  };
  const openFromList = (scenario: ScenarioDTO) => {
    startFrom(scenario);
    setListOpens((count) => count + 1);
    setPanelOpen(true);
  };
  const closeDialog = useCallback(() => setApplying(false), []);
  const closePanel = useCallback(() => {
    setSelectedShift(null);
    setPanelOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);
  const togglePanel = () => {
    if (panelOpen) return closePanel();
    setSelectedShift(null);
    setPanelOpen(true);
  };

  function select(shift: number) {
    const answersOwn = shift === shownRetirement(input, answer)?.shift;
    setSelectedShift(answersOwn || shift === pickedShift ? null : shift);
  }

  const extraMonthly = input.stopContributing ? null : answer.extraMonthlyForPlanned;

  return (
    <>
      <AnswerHeader
        input={input}
        answer={answer}
        picked={picked}
        earlyAccess={earlyAccess}
        capped={view.capped.length > 0 && !input.stopContributing}
        comparison={isScenario ? planLine(plan, planAnswer) : null}
        action={
          planAnswer.state.kind !== "missing" && (
            <button
              ref={triggerRef}
              type="button"
              className="btn-ghost"
              aria-expanded={panelOpen}
              onClick={togglePanel}
            >
              Try a scenario
            </button>
          )
        }
      >
        <YearStrip answer={answer} selectedShift={shown?.shift ?? null} onSelect={select} />
      </AnswerHeader>
      {panelOpen && planAnswer.state.kind !== "missing" && (
        <ScenarioPanel
          key={listOpens}
          plan={plan}
          overrides={overrides}
          onChange={changeScenario}
          onClose={closePanel}
          saved={view.scenarios}
          open={origin.scenario}
          onOpen={startFrom}
          canManage={canManage}
          onSaved={(scenario) => setOrigin((now) => (now.start === origin.start ? { ...now, scenario } : now))}
          onApply={() => setApplying(true)}
        />
      )}
      {shown && bands.length > 0 && (
        <BalanceChart bands={bands} retireYear={shown.year} isScenario={isScenario}>
          <Timeline input={input} shift={shown.shift} />
        </BalanceChart>
      )}
      {answer.planned && extraMonthly !== null && (
        <section aria-labelledby="help-heading" className="card mb-5 p-4">
          {isScenario && <ScenarioLabel />}
          <h2 id="help-heading" className="text-sm font-semibold">
            What would help
          </h2>
          <p className="mt-1 text-sm">
            Saving {formatUSDWhole(extraMonthly)} more a month would make {answer.planned.year} safe.
          </p>
        </section>
      )}
      {planAnswer.state.kind !== "missing" && (
        <ScenarioList
          plan={plan}
          answer={planAnswer}
          scenarios={view.scenarios}
          openId={panelOpen ? (origin.scenario?.id ?? null) : null}
          canManage={canManage}
          onOpen={openFromList}
          onDeleted={(id) => setOrigin((now) => (now.scenario?.id === id ? { ...now, scenario: null } : now))}
        />
      )}
      {applying && (
        <ApplyScenarioDialog
          plan={plan}
          overrides={overrides}
          onClose={closeDialog}
          onApplied={() => {
            closeDialog();
            startFrom(null);
            closePanel();
          }}
        />
      )}
    </>
  );
}
