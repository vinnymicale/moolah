/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { input, item, person } from "@/lib/retirement-plan/fixtures";
import type { ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { ApplyScenarioDialog } from "./ApplyScenarioDialog";

const actions = vi.hoisted(() => ({ applyScenarioAction: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/actions/retirement-scenarios", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const plan = input({
  people: [person()],
  items: [item({ id: "rent", name: "Rent" }), item({ id: "boat", name: "Boat" })],
});

function show(overrides: ScenarioOverrides, basePlan = plan) {
  const props = { onClose: vi.fn(), onApplied: vi.fn() };
  const { unmount } = render(<ApplyScenarioDialog plan={basePlan} overrides={overrides} {...props} />);
  return { ...props, unmount };
}
const dialog = () => within(screen.getByRole("dialog", { name: "Make this the plan" }));
const lines = () => dialog().queryAllByRole("listitem").map((li) => li.textContent);
const confirm = () => dialog().queryByRole("button", { name: "Make this the plan" });

beforeEach(() => {
  vi.clearAllMocks();
  actions.applyScenarioAction.mockResolvedValue({ ok: true });
});

describe("ApplyScenarioDialog", () => {
  it("lists what changes and what will be removed", () => {
    show({ annualSpending: 25_000, people: { a: { retireAge: 60 } }, items: { boat: false } });
    expect(lines()).toEqual([
      "Alex retirement age: 62 to 60",
      "Yearly spending: $30,000 to $25,000",
      "Boat will be removed",
    ]);
  });

  it("says extra savings aren't applied, and where to change them", () => {
    show({ annualSpending: 25_000, extraMonthlySavings: 500 });
    expect(lines()).toEqual(["Yearly spending: $30,000 to $25,000"]);
    const note = dialog().getByText(/^Extra savings aren't applied/);
    expect(note.textContent).toBe(
      "Extra savings aren't applied. To save $500 more a month, change your contributions.",
    );
    expect(within(note).getByRole("link", { name: "change your contributions" }).getAttribute("href")).toBe(
      "/retirement?tab=details#contributions",
    );
  });

  it("words a cut in savings as less", () => {
    show({ annualSpending: 25_000, extraMonthlySavings: -500 });
    expect(dialog().getByText(/^Extra savings/).textContent).toContain("To save $500 less a month,");
  });

  it("says contributions stay as they are when the scenario stops them", () => {
    show({ annualSpending: 25_000, stopContributing: true, extraMonthlySavings: 500 });
    expect(dialog().getByText("Stopping contributions isn't applied. Your contributions stay as they are.")).toBeTruthy();
    // Extra savings do nothing once contributions stop.
    expect(dialog().queryByText(/^Extra savings/)).toBeNull();
  });

  it.each<[string, ScenarioOverrides]>([
    ["matches the plan", { annualSpending: 30_000 }],
    ["only changes savings", { extraMonthlySavings: 500 }],
  ])("offers nothing to confirm when the scenario %s", (_, overrides) => {
    show(overrides);
    expect(dialog().getByText("Nothing in this scenario would change your plan.")).toBeTruthy();
    expect(confirm()).toBeNull();
  });

  it("applies once, then reports back and refreshes", async () => {
    let finish: (result: { ok: true }) => void = () => {};
    actions.applyScenarioAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { onApplied } = show({ annualSpending: 25_000 });
    fireEvent.click(confirm()!);
    const busy = dialog().getByRole("button", { name: "Saving..." }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(onApplied).not.toHaveBeenCalled();
    finish({ ok: true });
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(actions.applyScenarioAction).toHaveBeenCalledExactlyOnceWith({ annualSpending: 25_000 });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stays open with the reason when it fails", async () => {
    actions.applyScenarioAction.mockResolvedValue({ ok: false, error: "Item not found" });
    const { onApplied } = show({ annualSpending: 25_000 });
    fireEvent.click(confirm()!);
    expect((await dialog().findByRole("alert")).textContent).toBe("Item not found");
    expect(onApplied).not.toHaveBeenCalled();
    expect(confirm()).toBeTruthy();
  });

  // Applying deletes a switched-off item, and the server refuses ids it doesn't know.
  it("can apply a scenario again after its switched-off item is gone", async () => {
    const saved: ScenarioOverrides = { annualSpending: 25_000, items: { boat: false } };
    const first = show(saved);
    fireEvent.click(confirm()!);
    await waitFor(() => expect(first.onApplied).toHaveBeenCalled());
    expect(actions.applyScenarioAction).toHaveBeenLastCalledWith(saved);
    first.unmount();

    // Spending was edited back since, so the scenario still has something to change.
    const second = show(saved, { ...plan, items: [plan.items[0]] });
    expect(lines()).toEqual(["Yearly spending: $30,000 to $25,000"]);
    fireEvent.click(confirm()!);
    await waitFor(() => expect(second.onApplied).toHaveBeenCalled());
    expect(actions.applyScenarioAction).toHaveBeenLastCalledWith({ annualSpending: 25_000 });
  });
});
