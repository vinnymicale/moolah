import { lastYear } from "@/lib/retirement-plan/simulate";
import { buildLanes, type Segment, type SegmentKind } from "@/lib/retirement-plan/timeline";
import type { SimInput } from "@/lib/retirement-plan/types";
import { PLOT_LEFT, PLOT_RIGHT } from "./BalanceChart";

const BAR_STYLES: Record<SegmentKind, string> = {
  working: "border border-brand bg-brand text-brand-fg",
  covered: "border border-brand bg-surface",
  "not-working": "border border-dashed border-muted bg-surface",
  gap: "border border-warning bg-warning/25",
  medicare: "border border-line bg-surface2",
  "social-security": "border border-line bg-surface2",
};

// How wide a bar has to be before its label fits without being cut off.
const LABEL_FITS: Record<SegmentKind, string> = {
  working: "@min-[3.75rem]:block",
  covered: "@min-[3.75rem]:block",
  "not-working": "@min-[5rem]:block",
  gap: "@min-[2rem]:block",
  medicare: "@min-[4rem]:block",
  "social-security": "@min-[6rem]:block",
};

function describe({ label, from, to }: Segment): string {
  return to - from === 1 ? `${label}, ${from}` : `${label}, ${from} to ${to - 1}`;
}

/** Each person's work, cover and Social Security, lined up with the years of the chart above. */
export function Timeline({ input, shift }: { input: SimInput; shift: number }) {
  const people = buildLanes(input, shift);
  const first = input.startYear;
  const last = lastYear(input);
  // The chart's axis stops at its last point, so a bar can't run past it.
  const position = (year: number) => ((Math.min(year, last) - first) / Math.max(1, last - first)) * 100;
  const hasGap = people.some((p) => p.cover.some((s) => s.kind === "gap"));

  return (
    <div className="mt-4 space-y-3 border-t border-line pt-4">
      {people.map(({ personId, name, cover, income }) => (
        <div
          key={personId}
          role="group"
          aria-label={name}
          className="relative"
          style={{ paddingLeft: PLOT_LEFT, paddingRight: PLOT_RIGHT }}
        >
          <p className="absolute left-0 top-0 truncate pr-2 text-xs font-medium leading-6" style={{ width: PLOT_LEFT }} title={name} aria-hidden>
            {name}
          </p>
          <div className="space-y-1" aria-hidden>
            {[cover, income].map((segments, lane) =>
              segments.length === 0 ? null : (
                <div key={lane} className="relative h-6">
                  {segments.map((s) => (
                    <div
                      key={s.from}
                      title={describe(s)}
                      className={`@container absolute inset-y-0 overflow-hidden rounded text-center text-xs leading-[1.375rem] ${BAR_STYLES[s.kind]}`}
                      style={{ left: `${position(s.from)}%`, width: `${position(s.to) - position(s.from)}%` }}
                    >
                      <span className={`hidden whitespace-nowrap ${LABEL_FITS[s.kind]}`}>{s.label}</span>
                    </div>
                  ))}
                </div>
              ),
            )}
          </div>
          <ul className="sr-only">
            {[...cover, ...income].map((s) => (
              <li key={`${s.kind}-${s.from}`}>{describe(s)}</li>
            ))}
          </ul>
        </div>
      ))}
      {hasGap && (
        <p className="flex items-start gap-2 text-xs text-muted">
          <span className="mt-0.5 h-3 w-3 shrink-0 rounded-sm border border-warning bg-warning/25" aria-hidden />
          Gap: years paying for your own healthcare before Medicare.
        </p>
      )}
    </div>
  );
}
