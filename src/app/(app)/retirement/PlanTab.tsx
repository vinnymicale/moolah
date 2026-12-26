"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { formatUSDWhole } from "@/lib/money";
import type { RetirementPlanView, ScenarioDTO } from "@/lib/queries/retirement-plan";
import { answerPlan, type PlanAnswer } from "@/lib/retirement-plan/answer";
import { earlyAccessGap } from "@/lib/retirement-plan/early-access";
import { applyOverrides, pruneOverrides, type ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { simulateBands } from "@/lib/retirement-plan/simulate";
import { survivorCheck } from "@/lib/retirement-plan/survivor";
import type { SimInput } from "@/lib/retirement-plan/types";
import { AnswerHeader, ScenarioLabel } from "./AnswerHeader";
import { planLine, shownRetirement } from "./answer-copy";
import { ApplyScenarioDialog } from "./ApplyScenarioDialog";
import { BalanceChart } from "./BalanceChart";
import { DiscardChangesDialog } from "./DiscardChangesDialog";
import { ScenarioList } from "./ScenarioList";
import { ScenarioPanel, type OpenScenario } from "./ScenarioPanel";
import { SurvivorCard } from "./SurvivorCard";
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

/** Someone's changes measured against the plan as it is now, so equal ones compare equal. */
const changesFrom = (plan: SimInput, overrides: ScenarioOverrides) => JSON.stringify(pruneOverrides(plan, overrides));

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
  const applyRef = useRef<HTMLButtonElement>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  /** Kept while the panel is closed, so a stray Escape loses nothing. */
  const [overrides, setOverrides] = useState<ScenarioOverrides>({});
  /**
   * What the changes started from. `start` counts each new starting point, so a slow save
   * can tell the panel has moved on, and `saved` is what's safe to throw away.
   */
  const [origin, setOrigin] = useState<{ start: number; scenario: OpenScenario | null; saved: ScenarioOverrides }>({
    start: 0,
    scenario: null,
    saved: {},
  });
  const isUnsaved = changesFrom(plan, overrides) !== changesFrom(plan, origin.saved);
  /** The scenario waiting on "Discard unsaved changes?". */
  const [asking, setAsking] = useState<{ scenario: ScenarioDTO | null; fromList: boolean } | null>(null);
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
  const { bands, earlyAccess, survivor } = useMemo(
    () =>
      usesServer
        ? { bands: view.bands, earlyAccess: view.earlyAccess, survivor: view.survivor }
        : {
            bands: simulateBands(input, shownShift),
            earlyAccess: earlyAccessGap(input, view.accessAccounts, shownShift),
            survivor: survivorCheck(input, shownShift),
          },
    [input, usesServer, shownShift, view.accessAccounts, view.bands, view.earlyAccess, view.survivor],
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
  const startFrom = (scenario: ScenarioDTO | null, fromList = false) => {
    const saved = scenario ? pruneOverrides(plan, scenario.overrides) : {};
    changeScenario(saved);
    setOrigin(({ start }) => ({ start: start + 1, scenario, saved }));
    if (!fromList) return;
    setListOpens((count) => count + 1);
    setPanelOpen(true);
  };
  const askToStartFrom = (scenario: ScenarioDTO | null, fromList = false) => {
    if (isUnsaved) setAsking({ scenario, fromList });
    else startFrom(scenario, fromList);
  };
  const stopAsking = useCallback(() => setAsking(null), []);
  const closeDialog = useCallback(() => setApplying(false), []);

  // Safari doesn't focus a clicked button, so Modal has nothing to go back to there. Applying
  // closes the panel as well, which leaves the button that opened it.
  const wasApplying = useRef(false);
  useEffect(() => {
    if (wasApplying.current && !applying) (applyRef.current ?? triggerRef.current)?.focus({ preventScroll: true });
    wasApplying.current = applying;
  }, [applying]);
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
        plan={plan}
        canManage={canManage}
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
          start={origin.start}
          onOpen={askToStartFrom}
          onReset={() => startFrom(null)}
          canManage={canManage}
          onSaved={(scenario, saved) =>
            setOrigin((now) => (now.start === origin.start ? { ...now, scenario, saved } : now))
          }
          onApply={() => setApplying(true)}
          applyRef={applyRef}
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
      {survivor && <SurvivorCard check={survivor} input={input} isScenario={isScenario} canManage={canManage} />}
      {planAnswer.state.kind !== "missing" && (
        <ScenarioList
          plan={plan}
          answer={planAnswer}
          scenarios={view.scenarios}
          openId={panelOpen ? (origin.scenario?.id ?? null) : null}
          canManage={canManage}
          onOpen={(scenario) => askToStartFrom(scenario, true)}
          onDeleted={(id) => setOrigin((now) => (now.scenario?.id === id ? { ...now, scenario: null, saved: {} } : now))}
        />
      )}
      {asking && (
        <DiscardChangesDialog
          onDiscard={() => {
            stopAsking();
            startFrom(asking.scenario, asking.fromList);
          }}
          onKeep={() => {
            stopAsking();
            setPanelOpen(true);
          }}
          onClose={stopAsking}
        />
      )}
      {applying && (
        <ApplyScenarioDialog
          plan={plan}
          overrides={overrides}
          unsaved={isUnsaved}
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
