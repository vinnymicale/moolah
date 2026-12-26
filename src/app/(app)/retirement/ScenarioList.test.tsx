/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ScenarioDTO } from "@/lib/queries/retirement-plan";
import * as answers from "@/lib/retirement-plan/answer";
import type { AnswerState, PlanAnswer } from "@/lib/retirement-plan/answer";
import { input, item, person } from "@/lib/retirement-plan/fixtures";
import type { ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { ScenarioList } from "./ScenarioList";

const actions = vi.hoisted(() => ({ deleteScenarioAction: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/actions/retirement-scenarios", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/retirement-plan/answer", { spy: true });

const plan = input({
  people: [person(), person({ id: "b", name: "Sam", birthYear: 1970 })],
  items: [item({ id: "rent", name: "Rent" })],
});
const answer = (state: AnswerState): PlanAnswer => ({
  state,
  planned: null,
  cautious: null,
  years: [],
  extraMonthlyForPlanned: null,
});
const safeIn = (year: number) => answer({ kind: "safe", year, shift: 0, odds: 90 });
const never = {
  ...answer({ kind: "none", bestYear: 2045, shift: 0, bestOdds: 60, extraMonthly: null }),
  // Sam, the youngest, is 75 in the last one.
  years: [2044, 2045].map((year) => ({ year, shift: 0, odds: 60 })),
};

const scenario = (name: string, overrides: ScenarioOverrides): ScenarioDTO => ({
  id: name,
  name,
  overrides,
  createdByName: null,
  updatedAt: "",
});
/** Spending picks the answer, so each scenario's result is known in advance. */
const spend = (annualSpending: number) => scenario(`Spend ${annualSpending}`, { annualSpending });

type Props = React.ComponentProps<typeof ScenarioList>;
function show(scenarios: ScenarioDTO[], over: Partial<Props> = {}) {
  const props: Props = {
    plan,
    answer: safeIn(2035),
    scenarios,
    openId: null,
    canManage: true,
    onOpen: vi.fn(),
    onDeleted: vi.fn(),
    ...over,
  };
  const { rerender } = render(<ScenarioList {...props} />);
  return { ...props, update: (next: Partial<Props>) => rerender(<ScenarioList {...props} {...next} />) };
}
const row = (name: string) => within(screen.getByRole("button", { name }).closest("li")!);
const finish = () => act(() => vi.runAllTimersAsync());

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  actions.deleteScenarioAction.mockResolvedValue({ ok: true });
  vi.mocked(answers.answerPlan).mockImplementation(({ annualSpending }) => {
    if (annualSpending === 1) return answer({ kind: "now", odds: 99 });
    if (annualSpending === 2) return never;
    if (annualSpending === 3) return answer({ kind: "retired", odds: 72.9 });
    return safeIn(annualSpending);
  });
});
afterEach(() => vi.useRealTimers());

describe("ScenarioList", () => {
  it("compares each scenario with the plan", async () => {
    show([spend(2033), spend(2034), spend(2035), spend(2037), spend(1)]);
    await finish();
    expect(screen.getByText("Your plan: 2035, ages 68 and 65.")).toBeTruthy();
    const expected: [string, string, string][] = [
      ["Spend 2033", "2033, ages 66 and 63", "2 years sooner than your plan"],
      ["Spend 2034", "2034, ages 67 and 64", "1 year sooner than your plan"],
      ["Spend 2035", "2035, ages 68 and 65", "Same year as your plan"],
      ["Spend 2037", "2037, ages 70 and 67", "2 years later than your plan"],
      ["Spend 1", "2027, ages 60 and 57", "8 years sooner than your plan"],
    ];
    for (const [name, year, difference] of expected) {
      expect(row(name).getByText(year)).toBeTruthy();
      expect(row(name).getByText(difference)).toBeTruthy();
    }
  });

  it("gives no difference when either side has no safe year", async () => {
    const { update } = show([spend(2), spend(3)]);
    await finish();
    expect(row("Spend 2").getByText("Not by 75")).toBeTruthy();
    expect(row("Spend 3").getByText("Your money lasts to 65 in 72% of simulated markets")).toBeTruthy();
    expect(screen.queryByText(/than your plan|Same year/)).toBeNull();

    update({ answer: never, scenarios: [spend(2033)] });
    await finish();
    expect(screen.getByText("Your plan: Not by 75.")).toBeTruthy();
    expect(row("Spend 2033").getByText("2033, ages 66 and 63")).toBeTruthy();
    expect(screen.queryByText(/than your plan|Same year/)).toBeNull();
  });

  it("gives the age the search ran to, which a late planned year moves", async () => {
    const until2048 = { ...never, years: [...never.years, { year: 2048, shift: 3, odds: 60 }] };
    show([], { answer: until2048, scenarios: [spend(2033)] });
    await finish();
    expect(screen.getByText("Your plan: Not by 78.")).toBeTruthy();
  });

  it("shows placeholders first, then works out a few at a time", async () => {
    // Each calculation takes 20 ms, so 20 of them can't share one turn.
    const scenarios = Array.from({ length: 20 }, (_, i) => spend(2030 + i));
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const real = vi.mocked(answers.answerPlan).getMockImplementation()!;
    vi.mocked(answers.answerPlan).mockImplementation((i) => {
      clock += 20;
      return real(i);
    });

    show(scenarios);
    expect(answers.answerPlan).not.toHaveBeenCalled();
    expect(screen.getAllByText("Working it out...")).toHaveLength(20);

    const turns: number[] = [];
    while (screen.queryAllByText("Working it out...").length > 0 && turns.length < 100) {
      const before = vi.mocked(answers.answerPlan).mock.calls.length;
      await act(() => vi.advanceTimersToNextTimerAsync());
      turns.push(vi.mocked(answers.answerPlan).mock.calls.length - before);
    }
    expect(Math.max(...turns)).toBeLessThanOrEqual(3);
    expect(answers.answerPlan).toHaveBeenCalledTimes(20);
  });

  it("keeps answers through a refresh, and works out only what changed", async () => {
    const { update } = show([spend(2033), spend(2034)]);
    await finish();
    vi.mocked(answers.answerPlan).mockClear();

    update({ plan: structuredClone(plan), scenarios: [spend(2033), spend(2034), spend(2036)] });
    expect(screen.getAllByText("Working it out...")).toHaveLength(1);
    await finish();
    expect(answers.answerPlan).toHaveBeenCalledTimes(1);

    // A changed plan changes every scenario built on it.
    update({ plan: { ...plan, startingBalance: 5 }, scenarios: [spend(2033)] });
    expect(screen.getByText("Working it out...")).toBeTruthy();
    await finish();
    expect(answers.answerPlan).toHaveBeenCalledTimes(2);
  });

  it("opens a scenario without what the plan no longer has or already matches", async () => {
    const old = scenario("Old", {
      people: { gone: { retireAge: 60 }, a: { retireAge: 60 } },
      items: { gone: false },
      annualSpending: plan.annualSpending,
    });
    const { onOpen } = show([old]);
    await finish();
    fireEvent.click(screen.getByRole("button", { name: "Old" }));
    expect(onOpen).toHaveBeenCalledWith({ ...old, overrides: { people: { a: { retireAge: 60 } } } });
  });

  it("uses the plan's own answer for a scenario that now matches it", async () => {
    show([scenario("Applied", { items: { gone: false } })]);
    expect(row("Applied").getByText("Same year as your plan")).toBeTruthy();
    await finish();
    expect(answers.answerPlan).not.toHaveBeenCalled();
  });

  it("marks the scenario that is open", () => {
    show([spend(2033), spend(2034)], { openId: "Spend 2034" });
    expect(screen.getByRole("button", { name: "Spend 2034" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Spend 2033" }).getAttribute("aria-current")).toBeNull();
  });

  it("lets view-only people open scenarios but not delete them", () => {
    const { onOpen } = show([spend(2033)], { canManage: false });
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Spend 2033" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("says how to save one when there are none, but only to people who can", () => {
    const { update } = show([]);
    expect(screen.getByText("None saved yet. Try a scenario, then save it to compare it here.")).toBeTruthy();
    update({ canManage: false });
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("deletes after a second press, and moves focus to the heading", async () => {
    vi.useRealTimers();
    const { onDeleted } = show([spend(2033)]);
    const button = screen.getByRole("button", { name: "Delete Spend 2033" });
    // Safari leaves focus on the body when a button is clicked.
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(button);
    expect(actions.deleteScenarioAction).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("Spend 2033"));
    expect(actions.deleteScenarioAction).toHaveBeenCalledWith("Spend 2033");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Saved scenarios" }));
  });

  it("leaves focus where it has moved to while a delete is under way", async () => {
    vi.useRealTimers();
    let finish: (result: { ok: true }) => void = () => {};
    actions.deleteScenarioAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { onDeleted } = show([spend(2033), spend(2034)]);
    const button = screen.getByRole("button", { name: "Delete Spend 2033" });
    fireEvent.click(button);
    fireEvent.click(button);
    const other = screen.getByRole("button", { name: "Spend 2034" });
    other.focus();
    finish({ ok: true });
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(document.activeElement).toBe(other);
  });

  it("says why a delete failed and keeps the scenario open", async () => {
    vi.useRealTimers();
    actions.deleteScenarioAction.mockResolvedValue({ ok: false, error: "Someone already deleted this scenario." });
    const { onDeleted } = show([spend(2033)]);
    const button = screen.getByRole("button", { name: "Delete Spend 2033" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toBe("Someone already deleted this scenario.");
    expect(onDeleted).not.toHaveBeenCalled();
    // Someone else may have deleted it, so the list has to catch up.
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
