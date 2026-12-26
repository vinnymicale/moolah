/**
 * @vitest-environment jsdom
 */

import { describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { AnswerState, PlanAnswer } from "@/lib/retirement-plan/answer";
import { input, person } from "@/lib/retirement-plan/fixtures";
import type { SimPerson } from "@/lib/retirement-plan/types";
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

it("speaks to one person, without the note about both living", () => {
  render(<AnswerHeader input={input({ people: [person()] })} answer={answer(safe)} earlyAccess={null} />);
  expect(screen.getByRole("heading").textContent).toBe("You can retire in 2029");
  expect(screen.getByText(/^Age 62\./)).toBeTruthy();
  expect(screen.queryByText(/if one of you dies early/i)).toBeNull();
  expect(warnings()).toEqual([]);
});

it("points two people to the survivor check, and tells three there isn't one", () => {
  const people = [person(), person({ id: "b", name: "Sam" })];
  render(<AnswerHeader input={input({ people })} answer={answer(safe)} earlyAccess={null} />);
  expect(screen.getByRole("link", { name: "If one of you dies early" }).getAttribute("href")).toBe("#survivor");
  cleanup();
  people.push(person({ id: "c", name: "Kim" }));
  render(<AnswerHeader input={input({ people })} answer={answer(safe)} earlyAccess={null} />);
  expect(screen.queryByRole("link", { name: "If one of you dies early" })).toBeNull();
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

describe("someone still earning who has reached their planned year", () => {
  const retired = person({ name: "Sam", birthYear: 1970, retireAge: 57 });
  const later = person({ id: "b", name: "Alex", birthYear: 1970, retireAge: 65 });
  type Props = Partial<React.ComponentProps<typeof AnswerHeader>>;
  const show = (people: SimPerson[], props: Props = {}) =>
    render(<AnswerHeader input={input({ people })} answer={answer(safe)} earlyAccess={null} canManage {...props} />);
  const notice =
    "The plan counts Sam as retired, because they've reached the retirement age set for them (57). Still working? Change it under People.";

  it("says they are counted as retired, and where to change it", () => {
    show([retired, later]);
    expect(warnings()).toEqual([notice]);
    expect(screen.getByRole("link", { name: "People" }).getAttribute("href")).toBe("/retirement?tab=details#people");
  });

  it("has no link for someone who can't edit", () => {
    show([retired, later], { canManage: false });
    expect(warnings()).toEqual([notice]);
    expect(screen.queryByRole("link", { name: "People" })).toBeNull();
  });

  it("names several people in one notice", () => {
    show([retired, { ...later, retireAge: 55 }]);
    expect(warnings()).toEqual([
      "The plan counts Sam and Alex as retired, because they've reached the retirement ages set for them (57 and 55). Still working? Change them under People.",
    ]);
  });

  it("says nothing about someone without a salary, or before there is an answer", () => {
    show([{ ...retired, salary: 0 }, later]);
    expect(warnings()).toEqual([]);
    cleanup();
    show([retired], { answer: answer({ kind: "missing", field: "spending" }) });
    expect(warnings()).toEqual([]);
  });

  // Their age under People isn't what retired them here.
  it("points to the scenario when that is what retires them", () => {
    const plan = input({ people: [{ ...retired, retireAge: 65 }, later] });
    show([retired, later], { plan, comparison: "Your plan: you can both retire in 2035, 90%." });
    expect(warnings()).toEqual([
      "This scenario counts Sam as retired, because they've reached the retirement age set for them (57). Still working? Choose a later age in the scenario.",
    ]);
    cleanup();
    show([retired, later], { plan: input({ people: [retired, later] }), comparison: "Your plan: not there yet." });
    expect(warnings()).toEqual([notice]);
  });
});
