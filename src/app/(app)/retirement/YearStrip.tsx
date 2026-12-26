import { formatOdds, yearStrip, type PlanAnswer } from "@/lib/retirement-plan/answer";

const YEARS = 12;
const FEWEST_YEARS = 6;

/** The years around the answer. Pressing one shows it; nothing is saved. */
export function YearStrip({
  answer,
  selectedShift,
  onSelect,
}: {
  answer: PlanAnswer;
  selectedShift: number | null;
  onSelect: (shift: number) => void;
}) {
  const strip = yearStrip(answer, YEARS);
  if (strip.length === 0) return null;
  // The rest are hidden with CSS rather than left out, so nothing moves once the page loads.
  const always = new Set(yearStrip(answer, FEWEST_YEARS).map((y) => y.year));

  return (
    <section aria-labelledby="year-strip-heading" className="@container mt-4 border-t border-line pt-4">
      <h2 id="year-strip-heading" className="text-sm font-semibold">
        Odds by retirement year
      </h2>
      <p className="mb-3 mt-0.5 text-xs text-muted">
        The chance the money lasts. 85% or more counts as safe. Pick a year to see it.
      </p>
      <div className="flex gap-1 sm:gap-1.5">
        {strip.map(({ year, shift, odds }) => {
          const pressed = shift === selectedShift;
          return (
            <button
              key={year}
              type="button"
              aria-pressed={pressed}
              aria-label={`${year}, ${formatOdds(odds)} chance the money lasts`}
              onClick={() => onSelect(shift)}
              className={`min-w-0 flex-1 rounded-lg border px-0.5 py-2 text-center text-xs transition-colors ${
                pressed ? "border-brand bg-surface2 font-semibold" : "border-line hover:bg-surface2"
              } ${always.has(year) ? "" : "hidden @min-[38rem]:block"}`}
            >
              <span className="block tabular-nums">{formatOdds(odds)}</span>
              <span className="mx-auto my-1.5 flex h-8 w-3 items-end overflow-hidden rounded-sm bg-line" aria-hidden>
                <span className="w-full bg-brand" style={{ height: `${odds}%` }} />
              </span>
              <span className={`block tabular-nums ${pressed ? "" : "text-muted"}`}>{year}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
