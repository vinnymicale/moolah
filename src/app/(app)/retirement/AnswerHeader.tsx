import Link from "next/link";
import { Info, TriangleAlert } from "lucide-react";
import { assumptionLine, stopsBeforeClaiming, type PlanAnswer, type YearOdds } from "@/lib/retirement-plan/answer";
import type { EarlyAccess } from "@/lib/retirement-plan/early-access";
import type { SimInput } from "@/lib/retirement-plan/types";
import { CAPPED_TEXT, detailLines, earlyAccessText, headline, shownRetirement, stopWorkText } from "./answer-copy";

export function AnswerHeader({
  input,
  answer,
  picked = null,
  earlyAccess,
  capped = false,
  action,
  children,
}: {
  input: SimInput;
  answer: PlanAnswer;
  /** Another year being looked at. The headline stays on the answer. */
  picked?: YearOdds | null;
  earlyAccess: EarlyAccess | null;
  capped?: boolean;
  action?: React.ReactNode;
  /** Goes above the warnings, which come and go with the year being shown and would move it. */
  children?: React.ReactNode;
}) {
  const { state } = answer;
  const shown = picked ?? shownRetirement(input, answer);
  const [lead, ...rest] = detailLines(input, answer, picked);
  const stopping = shown ? stopsBeforeClaiming(input, shown.shift) : [];

  // These describe the year being shown, which the headline doesn't name when another
  // was picked, or when no year is safe and it's the planned one.
  const warnedYear = picked || state.kind === "none" ? (shown?.year ?? null) : null;
  const warnings = [
    earlyAccess && earlyAccessText(earlyAccess, warnedYear),
    stopping.length > 0 && stopWorkText(stopping, warnedYear),
    capped && CAPPED_TEXT,
  ].filter((text): text is string => Boolean(text));

  return (
    <section className="card mb-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div aria-live="polite">
          <h2 className="font-display text-3xl font-semibold tracking-tight md:text-4xl">
            {headline(state, input.people.length, input.planToAge)}
          </h2>
          {lead && <p className="mt-2">{lead}</p>}
        </div>
        {action}
      </div>

      {state.kind === "missing" ? (
        <Link
          href={`/retirement?tab=details#${state.field === "spending" ? "plan-settings" : "people"}`}
          className="mt-3 inline-block text-sm underline underline-offset-4"
        >
          {state.field === "spending" ? "Go to Plan settings" : "Go to People"}
        </Link>
      ) : (
        <>
          {rest.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {rest.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          )}
          <p className="mt-3 text-sm text-muted">{assumptionLine(input)}</p>
          {input.people.length > 1 && (
            <p className="mt-1 text-sm text-muted">
              This doesn&apos;t check what happens if one person dies early.
            </p>
          )}
        </>
      )}

      {children}

      {warnings.length > 0 && (
        <ul className="mt-4 space-y-2">
          {warnings.map((text) => (
            <li key={text} className="flex items-start gap-2 rounded-lg border border-line bg-surface2 px-3 py-2 text-sm">
              {text === CAPPED_TEXT ? (
                <Info size={16} className="mt-0.5 shrink-0 text-muted" aria-hidden />
              ) : (
                <TriangleAlert size={16} className="mt-0.5 shrink-0 text-muted" aria-hidden />
              )}
              <span>{text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
