import Link from "next/link";
import { formatOdds, SAFE_ODDS } from "@/lib/retirement-plan/answer";
import type { SurvivorCheck, SurvivorMoment } from "@/lib/retirement-plan/survivor";
import type { SimInput } from "@/lib/retirement-plan/types";
import { ScenarioLabel } from "./AnswerHeader";

function momentLabel({ when }: SurvivorMoment, moments: SurvivorMoment[]): string {
  if (when === "next") return "Next year";
  if (when === "retirement") return "When you retire";
  return moments.some((m) => m.when === "retirement") ? "10 years later" : "In 10 years";
}

function summary({ moments, rows }: SurvivorCheck, planToAge: number): string {
  const cases = rows.flatMap((row) => row.odds.map((odds, i) => ({ ...row, odds, year: moments[i].year })));
  const weakest = cases.reduce((a, b) => (b.odds < a.odds ? b : a));
  if (weakest.odds >= SAFE_ODDS) {
    return `In every case here, the money still lasts for the other person to ${planToAge} with safe odds.`;
  }
  return `The weakest case: if ${weakest.dies} dies in ${weakest.year}, the money lasts for ${weakest.survives} to ${planToAge} in ${formatOdds(weakest.odds)} of simulated markets. ${SAFE_ODDS}% or more counts as safe.`;
}

export function SurvivorCard({
  check,
  input,
  isScenario = false,
  canManage,
}: {
  check: SurvivorCheck;
  input: SimInput;
  isScenario?: boolean;
  canManage: boolean;
}) {
  const { moments, rows } = check;
  const married = input.filingStatus === "MARRIED_JOINT" || input.filingStatus === "MARRIED_SEPARATE";

  return (
    <section id="survivor" aria-labelledby="survivor-heading" className="card mb-5 scroll-mt-20 p-4">
      {isScenario && <ScenarioLabel />}
      <h2 id="survivor-heading" className="text-sm font-semibold">
        If one of you dies early
      </h2>
      <p className="mt-1 text-sm">{summary(check, input.planToAge)}</p>

      <table className="mt-4 w-full table-fixed text-sm">
        <thead>
          <tr className="border-b border-line align-bottom text-xs text-muted">
            <th scope="col" className="pb-2 pr-2 text-left font-normal">
              If this person dies
            </th>
            {moments.map((m) => (
              <th key={m.year} scope="col" className="pb-2 pl-2 text-right font-normal">
                {momentLabel(m, moments)}
                <span className="block font-medium text-text">{m.year}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.personId} className="border-b border-line align-top last:border-0">
              <th scope="row" className="wrap-anywhere py-2 pr-2 text-left font-medium">
                {row.dies}
              </th>
              {row.odds.map((odds, i) => (
                <td key={moments[i].year} className="py-2 pl-2 text-right tabular-nums">
                  {formatOdds(odds)}
                  {odds < SAFE_ODDS && <span className="block text-xs text-muted">Not safe</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <p className="mt-3 text-xs text-muted">
        Assumes the other person spends {input.survivorSpendingPercent}% as much
        {married
          ? " and keeps the larger of your two Social Security benefits."
          : ". You don't file as married, so no survivor Social Security is counted."}{" "}
        Life insurance and pensions that carry on aren&apos;t counted.
        {canManage && (
          <>
            {" "}
            Change the share in{" "}
            <Link href="/retirement?tab=details#plan-settings" className="underline underline-offset-4">
              Plan settings
            </Link>
            .
          </>
        )}
      </p>
    </section>
  );
}
