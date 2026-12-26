import { describe, expect, it } from "vitest";
import type { AnswerState, PlanAnswer } from "@/lib/retirement-plan/answer";
import { input, person } from "@/lib/retirement-plan/fixtures";
import { agesText, detailLines, earlyAccessText, headline, planLine, shownRetirement, stopWorkText } from "./answer-copy";

const safe: AnswerState = { kind: "safe", year: 2044, shift: -2, odds: 85.4 };
const none = (extraMonthly: number | null): AnswerState => ({
  kind: "none",
  bestYear: 2058,
  shift: 12,
  bestOdds: 62.9,
  extraMonthly,
});
const answer = (state: AnswerState, over: Partial<PlanAnswer> = {}): PlanAnswer => ({
  state,
  planned: { year: 2046, shift: 0, odds: 94.2 },
  cautious: null,
  years: [{ year: 2027, shift: -19, odds: 88 }],
  extraMonthlyForPlanned: null,
  ...over,
});
const couple = input({
  startYear: 2027,
  planToAge: 95,
  people: [person({ birthYear: 1986 }), person({ id: "b", name: "Sam", birthYear: 1988 })],
});

describe("headline", () => {
  it("names the year for one person, two people and more", () => {
    expect(headline(safe, 1)).toBe("You can retire in 2044");
    expect(headline(safe, 2)).toBe("You can both retire in 2044");
    expect(headline(safe, 3)).toBe("You can all retire in 2044");
  });

  it("says when it is already safe, and when no year is", () => {
    expect(headline({ kind: "now", odds: 91 }, 2)).toBe("You could retire now");
    expect(headline(none(500), 2)).toBe("Not there yet");
  });

  it("gives retired households their odds, rounded down", () => {
    const retired: AnswerState = { kind: "retired", odds: 84.9 };
    expect(headline(retired, 2)).toBe("Your money lasts to 95 in 84% of simulated markets");
    expect(headline(retired, 2, 100)).toBe("Your money lasts to 100 in 84% of simulated markets");
  });

  it("asks for what is missing instead of giving a year", () => {
    expect(headline({ kind: "missing", field: "spending" }, 2)).toBe("Add your yearly spending to see when you can retire");
    expect(headline({ kind: "missing", field: "salary" }, 1)).toBe("Add a salary to see when you can retire");
    expect(headline({ kind: "missing", field: "people" }, 0)).toBe("Add a person to see when you can retire");
  });
});

describe("detailLines", () => {
  it("lists ages and odds, then the planned year, then the cautious one", () => {
    const cautious = { year: 2047, shift: 1, odds: 96.8 };
    expect(detailLines(couple, answer(safe, { cautious }))).toEqual([
      "Ages 58 and 56. The money lasts to 95 in 85% of simulated markets.",
      "Your plan is 2046: 94%.",
      "More cautious: 2047, 96%",
    ]);
  });

  it("gives the best odds and the amount that would fix it", () => {
    expect(detailLines(couple, answer(none(1250), { planned: null }))).toEqual([
      "The best odds are 62%, retiring in 2058 at ages 72 and 70.",
      "Saving about $1,250 more a month would make 2058 safe.",
    ]);
  });

  // "What would help" says the same thing about the planned year.
  it("doesn't repeat the amount when the best year is the planned one", () => {
    const planned = { year: 2058, shift: 0, odds: 62.9 };
    expect(detailLines(couple, answer(none(1250), { planned, extraMonthlyForPlanned: 1250 }))).toEqual([
      "The best odds are 62%, retiring in 2058 at ages 72 and 70.",
      "Your plan is 2058: 62%.",
    ]);
  });

  it("opens with another year once one is picked", () => {
    const lines = detailLines(couple, answer(safe), { year: 2045, shift: -1, odds: 89.9 });
    expect(lines).toEqual([
      "If you retire in 2045: ages 59 and 57. The money lasts to 95 in 89% of simulated markets.",
      "Your plan is 2046: 94%.",
    ]);
  });

  it("gives only the best odds when no amount was found", () => {
    expect(detailLines(couple, answer(none(null), { planned: null }))).toEqual([
      "The best odds are 62%, retiring in 2058 at ages 72 and 70.",
    ]);
  });

  it("uses today's ages once the answer is now", () => {
    expect(detailLines(couple, answer({ kind: "now", odds: 88 }))[0]).toBe(
      "Ages 41 and 39. The money lasts to 95 in 88% of simulated markets.",
    );
  });

  it("says nothing while something is missing", () => {
    expect(detailLines(couple, answer({ kind: "missing", field: "spending" }, { planned: null }))).toEqual([]);
  });
});

it("lists any number of ages", () => {
  expect(agesText([58])).toBe("age 58");
  expect(agesText([58, 56, 30])).toBe("ages 58, 56 and 30");
});

// The server draws the chart and checks early access for this same year.
it("shows the headline year, or the planned one when no year is safe", () => {
  expect(shownRetirement(couple, answer(safe))).toEqual({ year: 2044, shift: -2 });
  expect(shownRetirement(couple, answer({ kind: "now", odds: 88 }))).toEqual({ year: 2027, shift: -19 });
  expect(shownRetirement(couple, answer(none(null)))).toEqual({ year: 2046, shift: 0 });
  expect(shownRetirement(couple, answer({ kind: "retired", odds: 90 }, { planned: null }))).toEqual({ year: null, shift: 0 });
  expect(shownRetirement(couple, answer({ kind: "missing", field: "spending" }))).toBeNull();
});

it("puts the plan's own answer in one line", () => {
  expect(planLine(couple, answer(safe))).toBe("Your plan: you can both retire in 2044, 85%.");
  expect(planLine(couple, answer({ kind: "now", odds: 88 }))).toBe("Your plan: you could retire now, 88%.");
  expect(planLine(couple, answer(none(null)))).toBe("Your plan: not there yet, 62% at best.");
  expect(planLine(couple, answer({ kind: "retired", odds: 90 }))).toBe(
    "Your plan: your money lasts to 95 in 90% of simulated markets.",
  );
});

it("doesn't call a scenario's year the plan's", () => {
  const lines = detailLines(couple, answer(safe), null, true);
  expect(lines).toContain("Retiring in 2046, at the ages set here: 94%.");
  expect(lines.join(" ")).not.toContain("Your plan is");
});

it("explains money that can't be reached early", () => {
  expect(earlyAccessText({ gap: 131_000, fromYear: 2040, untilYear: 2045 })).toBe(
    "You'd need about $131,000 before 59 1/2 that these accounts can't reach without a penalty. This is a rough check. Payments under rule 72(t) are one way around it.",
  );
});

it("names whose Social Security assumes more work", () => {
  expect(stopWorkText(["Sam"])).toBe(
    "Social Security for Sam assumes work continues until claiming. Enter the lower figure from ssa.gov for a more accurate year.",
  );
  expect(stopWorkText(["Sam", "Alex"])).toContain("Social Security for Sam and Alex assumes");
});
