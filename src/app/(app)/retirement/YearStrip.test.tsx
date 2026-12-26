/**
 * @vitest-environment jsdom
 */

import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { PlanAnswer, YearOdds } from "@/lib/retirement-plan/answer";
import { YearStrip } from "./YearStrip";

const years: YearOdds[] = Array.from({ length: 30 }, (_, i) => ({ year: 2027 + i, shift: i - 19, odds: 50 + i * 1.6 }));
const at = (year: number) => years.find((y) => y.year === year)!;
const answerFor = (year: number, over: Partial<PlanAnswer> = {}): PlanAnswer => ({
  state: { kind: "safe", ...at(year) },
  planned: at(2046),
  cautious: null,
  years,
  extraMonthlyForPlanned: null,
  ...over,
});
const buttons = () => screen.getAllByRole("button");
const alwaysShown = () => buttons().filter((b) => !b.classList.contains("hidden"));

it("names each year with its odds, rounded down", () => {
  render(<YearStrip answer={answerFor(2044)} selectedShift={-2} onSelect={() => {}} />);
  expect(buttons()).toHaveLength(12);
  expect(screen.getByRole("button", { name: "2044, 77% chance the money lasts" }).getAttribute("aria-pressed")).toBe("true");
  expect(buttons().filter((b) => b.getAttribute("aria-pressed") === "true")).toHaveLength(1);
});

// The safe year isn't always in the middle, so the six kept when space is short can't be fixed by position.
it.each([2027, 2029, 2044, 2056])("keeps six years around %i when space is short", (year) => {
  render(<YearStrip answer={answerFor(year)} selectedShift={null} onSelect={() => {}} />);
  expect(alwaysShown()).toHaveLength(6);
  // The sidebar takes room too, so the strip's own width decides, not the screen's.
  for (const b of buttons().filter((b) => b.classList.contains("hidden"))) expect(b.className).toMatch(/@min-\[/);
  expect(alwaysShown().some((b) => b.textContent?.includes(String(year)))).toBe(true);
});

it("reports the year that was pressed", () => {
  const onSelect = vi.fn();
  render(<YearStrip answer={answerFor(2044)} selectedShift={-2} onSelect={onSelect} />);
  fireEvent.click(screen.getByRole("button", { name: /^2046,/ }));
  expect(onSelect).toHaveBeenCalledWith(0);
});

it("shows nothing when there are no years to choose from", () => {
  const { container } = render(
    <YearStrip
      answer={answerFor(2044, { state: { kind: "retired", odds: 90 }, planned: null, years: [] })}
      selectedShift={0}
      onSelect={() => {}}
    />,
  );
  expect(container.innerHTML).toBe("");
});
