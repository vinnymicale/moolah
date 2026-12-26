"use client";

import {
  Area, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { ChartSkeleton } from "@/components/ChartSkeleton";
import { formatUSDWhole } from "@/lib/money";
import type { BandPoint } from "@/lib/retirement-plan/simulate";
import { useChartTheme } from "@/lib/useChartTheme";
import { useMounted } from "@/lib/useMounted";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { ScenarioLabel } from "./AnswerHeader";

// Space beside the plot. The timeline under the chart uses the same, so its years line up.
export const PLOT_LEFT = 78;
export const PLOT_RIGHT = 8;
const AXIS_WIDTH = 70;

const INK = "var(--brand)";
// Mixed rather than faded with fillOpacity, which the legend ignores.
const RANGE_FILL = "color-mix(in srgb, var(--brand) 14%, transparent)";

// The top of the range can reach tens of millions, too wide for the axis in full.
const compactUSD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

function BalanceTooltip({ active, payload }: { active?: boolean; payload?: { payload: BandPoint }[] }) {
  const point = active ? payload?.[0]?.payload : undefined;
  if (!point) return null;
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-medium">End of {point.year}</p>
      <p>
        <span className="text-muted">Middle outcome:</span>{" "}
        <span className="money font-medium">{formatUSDWhole(point.p50)}</span>
      </p>
      <p>
        <span className="text-muted">Likely range:</span>{" "}
        <span className="money font-medium">
          {formatUSDWhole(point.p10)} to {formatUSDWhole(point.p90)}
        </span>
      </p>
    </div>
  );
}

export function BalanceChart({
  bands,
  retireYear,
  isScenario = false,
  children,
}: {
  bands: BandPoint[];
  retireYear: number | null;
  isScenario?: boolean;
  /** Drawn under the plot, sharing its years. */
  children?: React.ReactNode;
}) {
  const theme = useChartTheme();
  const reducedMotion = usePrefersReducedMotion();
  const mounted = useMounted();
  // Restarting the animation on every step of a drag would leave the chart behind the slider.
  const animate = !reducedMotion && !isScenario;

  return (
    <div className="card mb-5 p-4">
      {isScenario && <ScenarioLabel />}
      <h2 className="text-sm font-semibold">
        {retireYear === null ? "Balance over time" : `Balance if you retire in ${retireYear}`}
      </h2>
      <p className="mb-3 mt-0.5 text-xs text-muted">
        In today&apos;s dollars. 8 in 10 simulated markets land in the shaded range.
      </p>
      <div className="h-80 min-[112rem]:h-[28rem]">
        {!mounted ? (
          <ChartSkeleton height="100%" />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={bands} margin={{ left: PLOT_LEFT - AXIS_WIDTH, right: PLOT_RIGHT, top: 20 }}>
              <CartesianGrid stroke={theme.grid} vertical={false} />
              <XAxis dataKey="year" type="number" domain={["dataMin", "dataMax"]} allowDecimals={false}
                tick={{ fill: theme.axis, fontSize: 12 }} tickLine={false} axisLine={false} minTickGap={40} />
              <YAxis tick={{ fill: theme.axis, fontSize: 12 }} tickLine={false} axisLine={false} width={AXIS_WIDTH}
                tickFormatter={(v: number) => compactUSD.format(v)} />
              <Tooltip content={<BalanceTooltip />} />
              {/* Recharts would print each label in its series color, too faint for the range. */}
              <Legend wrapperStyle={{ fontSize: 12 }}
                formatter={(name: string) => <span className="text-text">{name}</span>} />
              <Area type="monotone" dataKey={(p: BandPoint) => [p.p10, p.p90]} name="Likely range" stroke="none"
                fill={RANGE_FILL} fillOpacity={1} legendType="square" activeDot={false} isAnimationActive={animate} />
              <Line type="monotone" dataKey="p50" name="Middle outcome" stroke={INK} strokeWidth={2.5} dot={false}
                legendType="plainline" activeDot={{ r: 5 }} isAnimationActive={animate} />
              {retireYear !== null && (
                <ReferenceLine x={retireYear} stroke={theme.axis} strokeDasharray="3 3"
                  label={{ value: "Retire", position: "top", fill: theme.axis, fontSize: 11 }} />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
      {children}
    </div>
  );
}
