/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { RetirementPlanView } from "@/lib/queries/retirement-plan";
import { answerPlan, shownShift } from "@/lib/retirement-plan/answer";
import { input, person } from "@/lib/retirement-plan/fixtures";
import * as simulate from "@/lib/retirement-plan/simulate";
import { survivorCheck } from "@/lib/retirement-plan/survivor";
import type { SimInput } from "@/lib/retirement-plan/types";
import { PlanTab } from "./PlanTab";

// Recharts draws nothing without a real size, so stand in for it and show what it was given.
vi.mock("./BalanceChart", () => ({
  PLOT_LEFT: 78,
  PLOT_RIGHT: 8,
  BalanceChart: ({ bands, retireYear, children }: { bands: { p50: number }[]; retireYear: number; children: React.ReactNode }) => (
    <div>
      <h2>Balance if you retire in {retireYear}</h2>
      <output aria-label="Last balance">{bands.at(-1)?.p50}</output>
      {children}
    </div>
  ),
}));
vi.mock("@/lib/retirement-plan/simulate", { spy: true });
vi.mock("@/actions/retirement-scenarios", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const saver = (over: Partial<SimInput> = {}) =>
  input({ planToAge: 90, annualSpending: 20_000, people: [person({ ssMonthlyAtFra: 1_000 })], ...over });

function viewOf(plan: SimInput): RetirementPlanView {
  const answer = answerPlan(plan);
  const shift = shownShift(answer);
  return {
    status: "ready",
    input: plan,
    answer,
    bands: shift === null ? [] : simulate.simulateBands(plan, shift),
    earlyAccess: null,
    survivor: shift === null ? null : survivorCheck(plan, shift),
    accessAccounts: [],
    capped: [],
    people: [],
    scenarios: [],
    settings: null,
    items: [],
    accounts: [],
    members: [],
    spendingSuggestion: null,
    loanSuggestions: [],
    needsReview: false,
    spendingSource: null,
  };
}
function show(plan: SimInput) {
  const view = viewOf(plan);
  vi.clearAllMocks();
  render(<PlanTab view={view} canManage />);
  return view;
}
const live = () => document.querySelector("[aria-live=polite]")!;
const pressed = () => screen.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true");

beforeEach(() => vi.clearAllMocks());

describe("PlanTab", () => {
  // A browser can round differently from the server, so its numbers mustn't replace the first answer.
  it("draws the server's answer without calculating anything", () => {
    const view = show(saver());
    expect(simulate.simulateBands).not.toHaveBeenCalled();
    expect(simulate.simulateOdds).not.toHaveBeenCalled();
    expect(screen.getByRole("status", { name: "Last balance" }).textContent).toBe(String(view.bands.at(-1)?.p50));
    expect(pressed()).toHaveLength(1);
  });

  it("redraws everything for another year, and goes back when it is pressed again", () => {
    show(saver());
    const before = { live: live().textContent, title: screen.getByText(/^Balance if/).textContent, first: pressed()[0] };
    const work = () => within(screen.getByRole("group", { name: "Alex" })).getAllByRole("listitem")[0].textContent;
    const firstWork = work();

    const other = screen.getAllByRole("button").find((b) => b !== before.first && /^20[34]/.test(b.getAttribute("aria-label")!))!;
    const year = other.getAttribute("aria-label")!.slice(0, 4);
    fireEvent.click(other);

    expect(pressed()).toEqual([other]);
    expect(live().textContent).toContain(`If you retire in ${year}: age ${Number(year) - 1967}. The money lasts to 90 in`);
    expect(screen.getByText(/^Balance if/).textContent).toBe(`Balance if you retire in ${year}`);
    expect(work()).not.toBe(firstWork);

    fireEvent.click(other);
    expect(pressed()).toEqual([before.first]);
    expect(live().textContent).toBe(before.live);
  });

  it("shows the best year when none is safe, until the planned one is pressed", () => {
    const view = show(saver({ annualSpending: 60_000, people: [person({ retireAge: 66, ssMonthlyAtFra: 1_000 })] }));
    const { state, planned } = view.answer!;
    if (state.kind !== "none") throw new Error(`expected no safe year, got ${state.kind}`);
    expect(state.bestYear).not.toBe(planned!.year);
    const lastBalance = () => screen.getByRole("status", { name: "Last balance" }).textContent;
    const firstBar = () => within(screen.getByRole("group", { name: "Alex" })).getAllByRole("listitem")[0].textContent;
    const showsYear = (year: number) => {
      expect(pressed().map((b) => b.getAttribute("aria-label")!.slice(0, 4))).toEqual([String(year)]);
      expect(screen.getByText(/^Balance if/).textContent).toBe(`Balance if you retire in ${year}`);
      expect(firstBar()).toBe(`Working, 2027 to ${year - 1}`);
    };

    showsYear(state.bestYear);
    expect(live().textContent).toContain(`retiring in ${state.bestYear}`);
    expect(lastBalance()).toBe(String(view.bands.at(-1)?.p50));
    expect(simulate.simulateBands).not.toHaveBeenCalled();
    expect(screen.queryByText(/Social Security for Alex/)).toBeNull();

    const plannedButton = screen.getByRole("button", { name: new RegExp(`^${planned!.year}, `) });
    fireEvent.click(plannedButton);
    showsYear(planned!.year);
    expect(live().textContent).toContain(`If you retire in ${planned!.year}: `);
    expect(screen.getByText(new RegExp(`^If you retire in ${planned!.year}, Social Security for Alex`))).toBeTruthy();

    fireEvent.click(plannedButton);
    showsYear(state.bestYear);
    expect(live().textContent).toContain(`retiring in ${state.bestYear}`);
  });

  it("says what would make the planned year safe", () => {
    const view = viewOf(saver());
    view.answer = { ...view.answer!, planned: { year: 2041, shift: 0, odds: 70 }, extraMonthlyForPlanned: 1_250 };
    const { rerender } = render(<PlanTab view={view} canManage />);
    expect(screen.getByText("Saving $1,250 more a month would make 2041 safe.")).toBeTruthy();

    // Extra savings are ignored once contributions stop, so the advice would be wrong.
    rerender(<PlanTab view={{ ...view, input: { ...view.input!, stopContributing: true } }} canManage />);
    expect(screen.queryByText(/would make 2041 safe/)).toBeNull();
  });

  describe("trying a scenario", () => {
    const trigger = () => screen.getByRole("button", { name: "Try a scenario" });
    const panel = () => screen.queryByRole("complementary", { name: "Try a scenario" });
    const spend = (value: string) =>
      fireEvent.change(screen.getByRole("textbox", { name: "Yearly spending" }), { target: { value } });
    const answerText = () => live().querySelector("h2")!.textContent;

    it("keeps the server's numbers until something changes", () => {
      show(saver());
      fireEvent.click(trigger());
      expect(panel()).toBeTruthy();
      expect(simulate.simulateBands).not.toHaveBeenCalled();
      expect(simulate.simulateOdds).not.toHaveBeenCalled();
    });

    it("shows the scenario everywhere, labelled, beside the plan's own answer", () => {
      const view = show(saver());
      const planned = answerText()!;
      const bands = screen.getByRole("status", { name: "Last balance" }).textContent;
      const work = () => within(screen.getAllByRole("group", { name: "Alex" }).at(-1)!).getAllByRole("listitem")[0].textContent;
      const planWork = work();
      fireEvent.click(trigger());
      spend("16000");

      const tried = answerPlan({ ...view.input!, annualSpending: 16_000 });
      if (tried.state.kind !== "safe") throw new Error("pick a spending that is safe later than now");
      expect(answerText()).toBe(`You can retire in ${tried.state.year}`);
      expect(answerText()).not.toBe(planned);
      expect(screen.getByText(new RegExp(`^Your plan: you can retire in ${planned.slice(-4)}, \\d+%\\.$`))).toBeTruthy();
      expect(screen.getByText(/^Balance if/).textContent).toBe(`Balance if you retire in ${tried.state.year}`);
      expect(screen.getByRole("status", { name: "Last balance" }).textContent).not.toBe(bands);
      expect(pressed()[0].getAttribute("aria-label")).toContain(String(tried.state.year));
      expect(work()).not.toBe(planWork);
      // The year the scenario plans for isn't the plan's.
      expect(screen.queryByText(/^Your plan is \d{4}/)).toBeNull();
    });

    it("gives the scenario's healthcare cost for the year picked in it", () => {
      show(saver({ people: [person({ ssMonthlyAtFra: 1_000, healthcarePre65: 1_800, healthcareFrom65: 750 })] }));
      fireEvent.click(trigger());
      spend("16000");
      const line = () => screen.getByText(/^Assumes/).textContent;
      // Alex turns 65 in 2032.
      fireEvent.click(screen.getByRole("button", { name: /^2031, / }));
      expect(line()).toContain("healthcare before 65 at $1,800 each");
      fireEvent.click(screen.getByRole("button", { name: /^2033, / }));
      expect(line()).toContain("healthcare at $750 each");
    });

    it("warns about the IRS limit only while contributions go on", () => {
      const view = { ...viewOf(saver()), capped: [{ personId: "a", group: "deferral" as const }] };
      render(<PlanTab view={view} canManage />);
      const warning = () => screen.queryByText(/^Some contributions are over the IRS limit/);
      fireEvent.click(trigger());
      expect(warning()).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Stop contributing today" }));
      expect(warning()).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(warning()).toBeTruthy();
    });

    it("labels what would help the scenario", () => {
      show(saver());
      fireEvent.click(trigger());
      spend("24000");
      const help = within(screen.getByRole("region", { name: "What would help" }));
      expect(help.getByText("Scenario")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      const planHelp = screen.queryByRole("region", { name: "What would help" });
      expect(planHelp === null || within(planHelp).queryByText("Scenario") === null).toBe(true);
    });

    it("shows the best year when the scenario has no safe one", () => {
      const view = show(saver());
      fireEvent.click(trigger());
      spend("60000");
      const { state, planned } = answerPlan({ ...view.input!, annualSpending: 60_000 });
      if (state.kind !== "none") throw new Error(`expected no safe year, got ${state.kind}`);
      expect(state.bestYear).not.toBe(planned!.year);
      expect(answerText()).toBe("Not there yet");
      expect(screen.getByText(/^Balance if/).textContent).toBe(`Balance if you retire in ${state.bestYear}`);
      expect(pressed()[0].getAttribute("aria-label")).toContain(String(state.bestYear));
    });

    it("goes back to the plan on Reset", () => {
      show(saver());
      const before = answerText();
      fireEvent.click(trigger());
      spend("16000");
      expect(answerText()).not.toBe(before);
      fireEvent.click(screen.getByRole("button", { name: "Reset" }));
      expect(answerText()).toBe(before);
    });

    it("shows the plan again once closed, and brings the changes back when reopened", () => {
      show(saver());
      const before = answerText();
      fireEvent.click(trigger());
      spend("16000");
      const tried = answerText();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(trigger());
      expect(answerText()).toBe(before);
      expect(screen.queryByText(/^Your plan:/)).toBeNull();

      fireEvent.click(trigger());
      expect(answerText()).toBe(tried);
    });

    it("lets go of a picked year when the scenario changes", () => {
      show(saver());
      fireEvent.click(trigger());
      fireEvent.click(screen.getAllByRole("button").find((b) => /^20\d\d, /.test(b.getAttribute("aria-label") ?? "") && b !== pressed()[0])!);
      expect(live().textContent).toContain("If you retire in");
      spend("16000");
      expect(live().textContent).not.toContain("If you retire in");
    });
  });

  it("offers no years or help when everyone is retired", () => {
    show(saver({ people: [person({ birthYear: 1957 })] }));
    expect(screen.getByRole("heading", { name: /^Your money lasts to 90/ })).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Try a scenario"]);
    expect(screen.queryByText("What would help")).toBeNull();
  });

  it("shows only what is missing when there is no answer", () => {
    show(saver({ annualSpending: 0 }));
    expect(screen.getByRole("link", { name: "Go to Plan settings" }).getAttribute("href")).toBe("/retirement?tab=details#plan-settings");
    expect(screen.queryByText(/^Balance if/)).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
