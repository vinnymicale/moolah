/**
 * @vitest-environment jsdom
 */

import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { AnswerState, PlanAnswer } from "@/lib/retirement-plan/answer";
import { input, person } from "@/lib/retirement-plan/fixtures";
import { AnswerHeader } from "./AnswerHeader";

const gap = { gap: 131_000, fromYear: 2029, untilYear: 2031 };
const sam = person({ name: "Sam", ssMonthlyAtFra: 2_000 });
const safe: AnswerState = { kind: "safe", year: 2029, shift: 0, odds: 90 };
const none: AnswerState = { kind: "none", bestYear: 2032, shift: 3, bestOdds: 60, extraMonthly: null };
const answer = (state: AnswerState): PlanAnswer => ({
  state,
  planned: { year: 2029, shift: 0, odds: 50 },
  cautious: null,
  years: [],
  extraMonthlyForPlanned: null,
});
const warnings = () => screen.queryAllByRole("listitem").map((li) => li.textContent);

it("lists early access, then Social Security, then the IRS limit", () => {
  render(<AnswerHeader input={input({ people: [sam] })} answer={answer(safe)} earlyAccess={gap} capped />);
  expect(warnings()).toEqual([
    expect.stringMatching(/^You'd need about \$131,000 before 59 1\/2/),
    expect.stringMatching(/^Social Security for Sam assumes/),
    "Some contributions are over the IRS limit, so the plan counts only the allowed amount.",
  ]);
});

// The headline names no year here, and the planned one is in the text above the warnings too.
it("names the year the warnings describe when no year is safe", () => {
  render(<AnswerHeader input={input({ people: [sam] })} answer={answer(none)} earlyAccess={gap} capped />);
  expect(warnings()).toEqual([
    expect.stringMatching(/^If you retire in 2032, you'd need about \$131,000/),
    expect.stringMatching(/^If you retire in 2032, Social Security for Sam assumes/),
    expect.stringMatching(/^Some contributions/),
  ]);
});

it("speaks to one person, without the note about one of them dying", () => {
  render(<AnswerHeader input={input({ people: [person()] })} answer={answer(safe)} earlyAccess={null} />);
  expect(screen.getByRole("heading").textContent).toBe("You can retire in 2029");
  expect(screen.getByText(/^Age 62\./)).toBeTruthy();
  expect(screen.queryByText(/dies early/)).toBeNull();
  expect(warnings()).toEqual([]);
});

it("keeps that note for two people", () => {
  const people = [person(), person({ id: "b", name: "Sam" })];
  render(<AnswerHeader input={input({ people })} answer={answer(safe)} earlyAccess={null} />);
  expect(screen.getByText("This doesn't check what happens if one person dies early.")).toBeTruthy();
});

// Warnings differ by year, so anything below them would jump as years are pressed.
it("keeps what it is given above the warnings", () => {
  render(
    <AnswerHeader input={input({ people: [sam] })} answer={answer(safe)} earlyAccess={gap}>
      <button>2029</button>
    </AnswerHeader>,
  );
  const after = screen.getByRole("button").compareDocumentPosition(screen.getByRole("list"));
  expect(after & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("gives the healthcare cost for the year being shown", () => {
  const plan = input({
    planToAge: 90,
    people: [person({ retireAge: 65, healthcarePre65: 18_000, healthcareFrom65: 7_500 })],
  });
  const planned = { ...answer({ ...safe, year: 2032 }), planned: { year: 2032, shift: 0, odds: 90 } };
  const line = () => screen.getByText(/^Assumes/).textContent;
  const { rerender } = render(<AnswerHeader input={plan} answer={planned} earlyAccess={null} />);
  expect(line()).toContain("healthcare at $7,500 each");

  rerender(<AnswerHeader input={plan} answer={planned} picked={{ year: 2030, shift: -2, odds: 70 }} earlyAccess={null} />);
  expect(line()).toContain("healthcare before 65 at $18,000 each");

  const best: AnswerState = { ...none, bestYear: 2031, shift: -1 };
  rerender(<AnswerHeader input={plan} answer={{ ...planned, state: best }} earlyAccess={null} />);
  expect(line()).toContain("healthcare before 65 at $18,000 each");
});
