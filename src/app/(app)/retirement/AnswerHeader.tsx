import { Info, TriangleAlert } from "lucide-react";
import { assumptionLine, stopsBeforeClaiming, type PlanAnswer } from "@/lib/retirement-plan/answer";
import type { EarlyAccess } from "@/lib/retirement-plan/early-access";
import type { SimInput } from "@/lib/retirement-plan/types";
import { CAPPED_TEXT, detailLines, earlyAccessText, headline, shownRetirement, stopWorkText } from "./answer-copy";

export function AnswerHeader({
  input,
  answer,
  earlyAccess,
  capped = false,
  action,
}: {
  input: SimInput;
  answer: PlanAnswer;
  earlyAccess: EarlyAccess | null;
  capped?: boolean;
  action?: React.ReactNode;
}) {
  const { state } = answer;
  const shown = shownRetirement(input, answer);
  const [lead, ...rest] = detailLines(input, answer);
  const stopping = shown ? stopsBeforeClaiming(input, shown.shift) : [];

  // With no safe year these describe the planned one, not the year with the best odds.
  const warnedYear = state.kind === "none" ? (shown?.year ?? null) : null;
  const warnings = [
    earlyAccess && earlyAccessText(earlyAccess, warnedYear),
    stopping.length > 0 && stopWorkText(stopping, warnedYear),
    capped && CAPPED_TEXT,
  ].filter((text): text is string => Boolean(text));

  return (
    <section className="card mb-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="font-display text-3xl font-semibold tracking-tight md:text-4xl">
          {headline(state, input.people.length, input.planToAge)}
        </h2>
        {action}
      </div>

      {state.kind === "missing" ? (
        <a
          href={state.field === "spending" ? "#plan-settings" : "#people"}
          className="mt-3 inline-block text-sm underline underline-offset-4"
        >
          {state.field === "spending" ? "Go to Plan settings" : "Go to People"}
        </a>
      ) : (
        <>
          {lead && <p className="mt-2">{lead}</p>}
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
