/**
 * @vitest-environment jsdom
 */

import { expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { input, person } from "@/lib/retirement-plan/fixtures";
import { Timeline } from "./Timeline";

// Alex retires in 2029 and Sam in 2030. The chart runs from 2027 to 2058.
const alex = person({ ssMonthlyAtFra: 2_000 });
const sam = person({ id: "b", name: "Sam", birthYear: 1969, retireAge: 61 });
const couple = input({ planToAge: 90, people: [alex, sam] });
const list = (name: string) =>
  within(screen.getByRole("group", { name })).getAllByRole("listitem").map((li) => li.textContent);

it("lists every segment with its years, one group per person", () => {
  render(<Timeline input={couple} shift={0} />);
  expect(list("Alex")).toEqual([
    "Working, 2027 to 2028",
    "Covered, 2029",
    "Gap, 2030 to 2031",
    "Medicare, 2032 to 2058",
    "Social Security, 2034 to 2058",
  ]);
  expect(list("Sam")).toContain("Medicare, 2034 to 2058");
});

it("moves with the year being shown", () => {
  render(<Timeline input={couple} shift={2} />);
  expect(list("Alex")[0]).toBe("Working, 2027 to 2030");
});

it("places bars on the chart's years", () => {
  render(<Timeline input={couple} shift={0} />);
  const bar = screen.getAllByTitle("Medicare, 2032 to 2058")[0];
  expect(parseFloat(bar.style.left)).toBeCloseTo((5 / 31) * 100, 3);
  expect(parseFloat(bar.style.left) + parseFloat(bar.style.width)).toBeCloseTo(100, 3);
});

// The gap is often too narrow to carry its own label.
it("explains the gap color only when someone has one", () => {
  const { rerender } = render(<Timeline input={couple} shift={0} />);
  expect(screen.getByText(/^Gap: /)).toBeTruthy();
  rerender(<Timeline input={couple} shift={10} />);
  expect(screen.queryByText(/^Gap: /)).toBeNull();
});
