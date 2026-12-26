/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { RetirementPlanView, ScenarioDTO } from "@/lib/queries/retirement-plan";
import { answerPlan } from "@/lib/retirement-plan/answer";
import { input, item, person } from "@/lib/retirement-plan/fixtures";
import type { SimInput } from "@/lib/retirement-plan/types";
import { PlanTab } from "./PlanTab";

vi.mock("./BalanceChart", () => ({ PLOT_LEFT: 78, PLOT_RIGHT: 8, BalanceChart: () => null }));
const actions = vi.hoisted(() => ({
  saveScenarioAction: vi.fn(),
  deleteScenarioAction: vi.fn(),
  applyScenarioAction: vi.fn(),
}));
vi.mock("@/actions/retirement-scenarios", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const boat = item({ id: "boat", name: "Boat" });
const rent = item({ id: "rent", name: "Rent" });
const plan = (over: Partial<SimInput> = {}) =>
  input({
    planToAge: 90,
    annualSpending: 20_000,
    people: [person({ ssMonthlyAtFra: 1_000 })],
    items: [boat, rent],
    ...over,
  });

const saved = (id: string, name: string, overrides: ScenarioDTO["overrides"]): ScenarioDTO => ({
  id,
  name,
  overrides,
  createdByName: null,
});
const cheap = saved("s1", "Cheap", { annualSpending: 16_000 });
const noBoat = saved("s2", "No boat", { items: { boat: false } });

function viewOf(basePlan: SimInput, scenarios: ScenarioDTO[]): RetirementPlanView {
  return {
    status: "ready",
    input: basePlan,
    answer: answerPlan(basePlan),
    bands: [],
    earlyAccess: null,
    accessAccounts: [],
    capped: [],
    people: [],
    scenarios,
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
function show(scenarios: ScenarioDTO[], canManage = true, basePlan = plan()) {
  const { rerender } = render(<PlanTab view={viewOf(basePlan, scenarios)} canManage={canManage} />);
  return {
    /** What a refresh brings after a write. */
    refreshed: (next: SimInput, nextScenarios: ScenarioDTO[]) =>
      rerender(<PlanTab view={viewOf(next, nextScenarios)} canManage={canManage} />),
  };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const panel = () => screen.queryByRole("complementary", { name: "Try a scenario" });
const spending = () => screen.getByRole("textbox", { name: "Yearly spending" }) as HTMLInputElement;
const scenarioName = () => screen.getByRole("textbox", { name: "Scenario name" }) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const dialog = () => within(screen.getByRole("dialog"));

beforeEach(() => {
  vi.clearAllMocks();
  actions.saveScenarioAction.mockResolvedValue({ ok: true, data: { id: "new" } });
  actions.deleteScenarioAction.mockResolvedValue({ ok: true });
  actions.applyScenarioAction.mockResolvedValue({ ok: true });
});

describe("saved scenarios on the Plan tab", () => {
  it("opens a scenario from the list in the panel, and another over it", () => {
    show([cheap, noBoat]);
    press("Cheap");
    expect(panel()!.contains(document.activeElement)).toBe(true);
    expect(spending().value).toBe("$16,000");
    expect(scenarioName().value).toBe("Cheap");
    expect(screen.getByRole("button", { name: "Cheap" }).getAttribute("aria-current")).toBe("true");

    press("No boat");
    expect(spending().value).toBe("$20,000");
    expect(scenarioName().value).toBe("No boat");
    expect((screen.getByRole("checkbox", { name: "Boat" }) as HTMLInputElement).checked).toBe(false);
  });

  it("marks nothing as open once the panel is closed", () => {
    show([cheap]);
    press("Cheap");
    press("Close");
    expect(screen.getByRole("button", { name: "Cheap" }).getAttribute("aria-current")).toBeNull();
  });

  it("applies a scenario that removes an item, then saves and applies it again", async () => {
    const { refreshed } = show([noBoat]);
    press("No boat");
    press("Make this the plan");
    fireEvent.click(dialog().getByRole("button", { name: "Make this the plan" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(actions.applyScenarioAction).toHaveBeenLastCalledWith({ items: { boat: false } });
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try a scenario" }));

    // The item is gone, and the saved scenario still names it.
    refreshed(plan({ items: [rent] }), [noBoat]);
    press("No boat");
    fireEvent.click(screen.getByRole("checkbox", { name: "Rent" }));
    press("Save");
    await screen.findByText("Saved.");
    expect(actions.saveScenarioAction).toHaveBeenLastCalledWith("s2", { name: "No boat", overrides: { items: { rent: false } } });

    press("Make this the plan");
    fireEvent.click(dialog().getByRole("button", { name: "Make this the plan" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(actions.applyScenarioAction).toHaveBeenLastCalledWith({ items: { rent: false } });
  });

  it("opens and applies a scenario naming things this viewer wasn't sent", async () => {
    show([
      saved("s3", "Partly hidden", {
        annualSpending: 16_000,
        items: { hidden: false },
        people: { hidden: { retireAge: 60 } },
      }),
    ]);
    press("Partly hidden");
    expect(spending().value).toBe("$16,000");
    press("Make this the plan");
    fireEvent.click(dialog().getByRole("button", { name: "Make this the plan" }));
    await waitFor(() => expect(actions.applyScenarioAction).toHaveBeenCalledWith({ annualSpending: 16_000 }));
  });

  it("opens a scenario without a claiming age that has passed since it was saved", () => {
    // 67 this year, and planning to claim at 70.
    const older = plan({ people: [person({ birthYear: 1960, retireAge: 72, claimAge: 70, ssMonthlyAtFra: 1_000 })] });
    const old = saved("s4", "Claim early", { people: { a: { claimAge: 65 } }, annualSpending: 16_000 });
    const claiming = () => (screen.getByRole("textbox", { name: "Social Security claiming age" }) as HTMLInputElement).value;
    show([old], true, older);
    press("Claim early");
    expect(claiming()).toBe("70");
    expect(spending().value).toBe("$16,000");

    press("Reset");
    fireEvent.change(screen.getByRole("combobox", { name: "Start from" }), { target: { value: "s4" } });
    expect(claiming()).toBe("70");
    expect(spending().value).toBe("$16,000");
  });

  it("doesn't tie a slow save to a scenario opened since", async () => {
    let finish: (result: { ok: true; data: { id: string } }) => void = () => {};
    actions.saveScenarioAction.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    show([noBoat]);
    press("Try a scenario");
    type(spending(), "16000");
    type(scenarioName(), "Slow");
    press("Save");
    press("No boat");
    await act(async () => finish({ ok: true, data: { id: "slow" } }));
    expect(scenarioName().value).toBe("No boat");
    press("Save");
    await waitFor(() => expect(actions.saveScenarioAction).toHaveBeenCalledTimes(2));
    expect(actions.saveScenarioAction.mock.lastCall![0]).toBe("s2");
  });

  it("saves as new once the open scenario has been deleted", async () => {
    show([cheap]);
    press("Cheap");
    press("Delete Cheap");
    press("Confirm delete Cheap");
    await waitFor(() => expect(scenarioName().value).toBe(""));
    expect(spending().value).toBe("$16,000");
    type(scenarioName(), "Again");
    press("Save");
    await waitFor(() => expect(actions.saveScenarioAction).toHaveBeenCalled());
    expect(actions.saveScenarioAction.mock.lastCall![0]).toBeNull();
  });

  it("lets view-only people open a scenario, with nothing to save, delete or apply", () => {
    show([cheap], false);
    press("Cheap");
    expect(spending().value).toBe("$16,000");
    expect(screen.queryByRole("button", { name: /Save|Delete|Make this the plan/ })).toBeNull();
  });
});
