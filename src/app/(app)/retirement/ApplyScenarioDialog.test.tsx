/**
 * @vitest-environment jsdom
 */

import { Suspense, use, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { input, item, person } from "@/lib/retirement-plan/fixtures";
import type { ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import { ApplyScenarioDialog } from "./ApplyScenarioDialog";

const actions = vi.hoisted(() => ({ applyScenarioAction: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/actions/retirement-scenarios", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const applied = { ok: true, data: { applied: true } };
const plan = input({
  people: [person()],
  items: [item({ id: "rent", name: "Rent" }), item({ id: "boat", name: "Boat" })],
});

function show(overrides: ScenarioOverrides, basePlan = plan, unsaved = false) {
  const props = { unsaved, onClose: vi.fn(), onApplied: vi.fn() };
  const { unmount, rerender } = render(<ApplyScenarioDialog plan={basePlan} overrides={overrides} {...props} />);
  return {
    ...props,
    unmount,
    refreshed: (next: typeof plan) => rerender(<ApplyScenarioDialog plan={next} overrides={overrides} {...props} />),
  };
}
const dialog = () => within(screen.getByRole("dialog", { name: "Make this the plan" }));
const lines = () => dialog().queryAllByRole("listitem").map((li) => li.textContent);
const confirm = () => dialog().queryByRole("button", { name: "Make this the plan" });

beforeEach(() => {
  vi.clearAllMocks();
  refresh.mockReset();
  actions.applyScenarioAction.mockResolvedValue(applied);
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
    let finish: (result: typeof applied) => void = () => {};
    actions.applyScenarioAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { onApplied } = show({ annualSpending: 25_000 });
    fireEvent.click(confirm()!);
    const busy = dialog().getByRole("button", { name: "Saving..." }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(onApplied).not.toHaveBeenCalled();
    finish(applied);
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(actions.applyScenarioAction).toHaveBeenCalledExactlyOnceWith(
      { annualSpending: 25_000 },
      { people: {}, items: {}, settings: { annualSpending: 30_000 } },
    );
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stays open in the demo and says nothing was saved", async () => {
    actions.applyScenarioAction.mockResolvedValue({ ok: true, data: { applied: false } });
    const { onApplied, onClose } = show({ annualSpending: 25_000 });
    fireEvent.click(confirm()!);
    expect(await dialog().findByText("This is a demo, so nothing is saved.")).toBeTruthy();
    expect(onApplied).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(lines()).toEqual(["Yearly spending: $30,000 to $25,000"]);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays open with the reason when it fails, and fetches the plan as it is now", async () => {
    const error = "The plan has changed. Check the changes again.";
    actions.applyScenarioAction.mockResolvedValue({ ok: false, error });
    const { onApplied, onClose, refreshed } = show({ annualSpending: 25_000 });
    fireEvent.click(confirm()!);
    expect((await dialog().findByRole("alert")).textContent).toBe(error);
    expect(onApplied).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);

    refreshed({ ...plan, annualSpending: 41_000 });
    expect(lines()).toEqual(["Yearly spending: $41,000 to $25,000"]);
    expect(dialog().getByRole("alert")).toBeTruthy();
    fireEvent.click(confirm()!);
    await waitFor(() => expect(actions.applyScenarioAction).toHaveBeenCalledTimes(2));
    expect(actions.applyScenarioAction.mock.lastCall![1].settings).toEqual({ annualSpending: 41_000 });
    await dialog().findByRole("alert");
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can't be closed while it is applying", async () => {
    let finish: (result: { ok: false; error: string }) => void = () => {};
    actions.applyScenarioAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { onClose } = show({ annualSpending: 25_000 });
    fireEvent.click(confirm()!);
    const tryAll = () => {
      fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
      fireEvent.click(dialog().getByRole("button", { name: "Close" }));
      fireEvent.click(document.querySelector('[aria-hidden="true"].fixed')!);
      fireEvent.keyDown(document, { key: "Escape" });
    };
    tryAll();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish({ ok: false, error: "No" }));
    tryAll();
    expect(onClose).toHaveBeenCalledTimes(4);
  });

  it("stays on Saving, showing what was confirmed, until the refreshed plan arrives", async () => {
    let arrive: (next: typeof plan) => void = () => {};
    const fetched = new Promise<typeof plan>((resolve) => (arrive = resolve));
    const onApplied = vi.fn();
    function Page() {
      const [source, setSource] = useState<Promise<typeof plan> | null>(null);
      refresh.mockImplementation(() => setSource(fetched));
      const shown = source ? use(source) : plan;
      return (
        <ApplyScenarioDialog plan={shown} overrides={{ annualSpending: 25_000 }} unsaved={false} onClose={vi.fn()} onApplied={onApplied} />
      );
    }
    render(<Suspense fallback="loading"><Page /></Suspense>);
    fireEvent.click(confirm()!);
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(dialog().getByRole("button", { name: "Saving..." })).toBeTruthy();
    expect(onApplied).not.toHaveBeenCalled();

    await act(async () => arrive({ ...plan, annualSpending: 25_000 }));
    expect(onApplied).toHaveBeenCalled();
    expect(lines()).toEqual(["Yearly spending: $30,000 to $25,000"]);
  });

  it("suggests saving first beside the link away, when there is something to lose", () => {
    const text = "Save this scenario first if you want to keep it.";
    const saved = show({ extraMonthlySavings: 500 });
    expect(dialog().queryByText(text, { exact: false })).toBeNull();
    saved.unmount();
    show({ extraMonthlySavings: 500 }, plan, true);
    expect(dialog().getByText(text, { exact: false })).toBeTruthy();
  });

  // Applying deletes a switched-off item, and the server refuses ids it doesn't know.
  it("can apply a scenario again after its switched-off item is gone", async () => {
    const saved: ScenarioOverrides = { annualSpending: 25_000, items: { boat: false } };
    const first = show(saved);
    fireEvent.click(confirm()!);
    await waitFor(() => expect(first.onApplied).toHaveBeenCalled());
    expect(actions.applyScenarioAction).toHaveBeenLastCalledWith(saved, {
      people: {},
      items: { boat: plan.items[1] },
      settings: { annualSpending: 30_000 },
    });
    first.unmount();

    // Spending was edited back since, so the scenario still has something to change.
    const second = show(saved, { ...plan, items: [plan.items[0]] });
    expect(lines()).toEqual(["Yearly spending: $30,000 to $25,000"]);
    fireEvent.click(confirm()!);
    await waitFor(() => expect(second.onApplied).toHaveBeenCalled());
    expect(actions.applyScenarioAction).toHaveBeenLastCalledWith({ annualSpending: 25_000 }, expect.anything());
  });
});
