"use client";

import { useMemo, useState } from "react";
import { formatUSDWhole } from "@/lib/money";
import type { RetirementPlanView } from "@/lib/queries/retirement-plan";
import type { PlanAnswer } from "@/lib/retirement-plan/answer";
import { earlyAccessGap } from "@/lib/retirement-plan/early-access";
import { simulateBands } from "@/lib/retirement-plan/simulate";
import type { SimInput } from "@/lib/retirement-plan/types";
import { AnswerHeader } from "./AnswerHeader";
import { shownRetirement } from "./answer-copy";
import { BalanceChart } from "./BalanceChart";
import { Timeline } from "./Timeline";
import { YearStrip } from "./YearStrip";

export function PlanTab({ view }: { view: RetirementPlanView; canManage: boolean }) {
  const { input, answer } = view;
  if (!input || !answer) return null;
  return <Plan view={view} input={input} answer={answer} />;
}

function Plan({ view, input, answer }: { view: RetirementPlanView; input: SimInput; answer: PlanAnswer }) {
  /** Null shows the answer's own year. */
  const [selectedShift, setSelectedShift] = useState<number | null>(null);

  // A refresh can bring a new answer that no longer covers the year picked.
  const picked = answer.years.find((y) => y.shift === selectedShift) ?? null;
  const pickedShift = picked?.shift ?? null;
  const shown = picked ?? shownRetirement(input, answer);

  // The server's numbers stay until another year is picked, so loading never redraws them.
  const { bands, earlyAccess } = useMemo(
    () =>
      pickedShift === null
        ? { bands: view.bands, earlyAccess: view.earlyAccess }
        : {
            bands: simulateBands(input, pickedShift),
            earlyAccess: earlyAccessGap(input, view.accessAccounts, pickedShift),
          },
    [input, pickedShift, view.accessAccounts, view.bands, view.earlyAccess],
  );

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
        capped={view.capped.length > 0}
      >
        <YearStrip answer={answer} selectedShift={shown?.shift ?? null} onSelect={select} />
      </AnswerHeader>
      {shown && bands.length > 0 && (
        <BalanceChart bands={bands} retireYear={shown.year}>
          <Timeline input={input} shift={shown.shift} />
        </BalanceChart>
      )}
      {answer.planned && extraMonthly !== null && (
        <section aria-labelledby="help-heading" className="card mb-5 p-4">
          <h2 id="help-heading" className="text-sm font-semibold">
            What would help
          </h2>
          <p className="mt-1 text-sm">
            Saving {formatUSDWhole(extraMonthly)} more a month would make {answer.planned.year} safe.
          </p>
        </section>
      )}
    </>
  );
}
