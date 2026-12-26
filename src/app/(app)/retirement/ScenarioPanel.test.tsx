/**
 * @vitest-environment jsdom
 */

import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ScenarioDTO } from "@/lib/queries/retirement-plan";
import { input, item, person } from "@/lib/retirement-plan/fixtures";
import type { ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import type { SimInput } from "@/lib/retirement-plan/types";
import { ScenarioPanel, type OpenScenario } from "./ScenarioPanel";

const actions = vi.hoisted(() => ({ saveScenarioAction: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/actions/retirement-scenarios", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

beforeEach(() => {
  vi.clearAllMocks();
  actions.saveScenarioAction.mockResolvedValue({ ok: true, data: { id: "new", updatedAt: "v2" } });
});

const alex = person({ healthcarePre65: 18_000 });
const sam = person({ id: "b", name: "Sam", birthYear: 1970 });
const plan = (over: Partial<SimInput> = {}) =>
  input({ people: [alex, sam], annualSpending: 60_000, expectedReturn: 7, ...over });

/** Keeps the overrides, as the page does, and reports each change. */
function show(
  basePlan: SimInput,
  initial: ScenarioOverrides = {},
  over: { saved?: ScenarioDTO[]; open?: ScenarioDTO; canManage?: boolean } = {},
) {
  const onChange = vi.fn();
  const onClose = vi.fn();
  const onApply = vi.fn();
  const onSaved = vi.fn();
  function Page() {
    const [overrides, setOverrides] = useState(initial);
    const [open, setOpen] = useState<OpenScenario | null>(over.open ?? null);
    const [start, setStart] = useState(0);
    const startFrom = (next: ScenarioDTO | null) => {
      setOpen(next);
      setStart((n) => n + 1);
      onChange(next?.overrides ?? {});
      setOverrides(next?.overrides ?? {});
    };
    return (
      <ScenarioPanel
        plan={basePlan}
        overrides={overrides}
        onChange={(next) => {
          onChange(next);
          setOverrides(next);
        }}
        onClose={onClose}
        saved={over.saved ?? []}
        open={open}
        start={start}
        onOpen={startFrom}
        onReset={() => startFrom(null)}
        canManage={over.canManage ?? true}
        onSaved={(next, savedOverrides) => {
          onSaved(next, savedOverrides);
          setOpen(next);
        }}
        onApply={onApply}
      />
    );
  }
  const { rerender } = render(<Page />);
  return { onChange, onClose, onApply, onSaved, rerender: () => rerender(<Page />) };
}

const unused = { saved: [], open: null, start: 0, onOpen: vi.fn(), onReset: vi.fn(), canManage: true, onSaved: vi.fn(), onApply: vi.fn() };
const group = (name: string) => within(screen.getByRole("group", { name }));
type Scope = Pick<ReturnType<typeof within>, "getByRole">;
const slider = (name: string, scope: Scope = screen) => scope.getByRole("slider", { name }) as HTMLInputElement;
const field = (name: string, scope: Scope = screen) => scope.getByRole("textbox", { name }) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const range = (el: HTMLInputElement) => [el.min, el.max, el.step].map(Number);

describe("ScenarioPanel", () => {
  it("is a labelled panel, not a dialog, that says the plan is untouched", () => {
    show(plan());
    const panel = screen.getByRole("complementary", { name: "Try a scenario" });
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(screen.getByText("Trying a scenario. Your plan hasn't changed.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers the agreed ranges", () => {
    show(plan());
    expect(range(slider("Retirement age", group("Alex")))).toEqual([60, 75, 1]);
    expect(range(slider("Social Security claiming age", group("Alex")))).toEqual([62, 70, 1]);
    expect(range(slider("Healthcare before 65, per year", group("Alex")))).toEqual([0, 40_000, 500]);
    expect(range(slider("Extra saved per month"))).toEqual([-5_000, 10_000, 50]);
    expect(range(slider("Yearly spending"))).toEqual([10_000, 300_000, 1_000]);
    expect(range(slider("Expected return"))).toEqual([1, 12, 0.5]);
  });

  it("widens a range to reach the plan's own value", () => {
    show(plan({ annualSpending: 350_500, expectedReturn: 0.5, people: [person({ retireAge: 80 })] }));
    expect(range(slider("Yearly spending"))).toEqual([10_000, 351_000, 1_000]);
    expect(range(slider("Expected return"))).toEqual([0.5, 12, 0.5]);
    expect(range(slider("Retirement age"))).toEqual([60, 80, 1]);
  });

  it("never lets a widened spending range reach zero", () => {
    show(plan({ annualSpending: 500 }));
    expect(range(slider("Yearly spending"))[0]).toBe(500);
  });

  it("changes one person and leaves the other alone", () => {
    const { onChange } = show(plan());
    type(slider("Retirement age", group("Sam")), "65");
    expect(onChange).toHaveBeenLastCalledWith({ people: { b: { retireAge: 65 } } });
    expect(field("Retirement age", group("Sam")).value).toBe("65");
    expect(field("Retirement age", group("Alex")).value).toBe("62");
  });

  it("drops a change that lands back on the plan", () => {
    const { onChange } = show(plan(), { annualSpending: 50_000 });
    type(slider("Yearly spending"), "60000");
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("hides the retirement age for people who are retired or have no salary", () => {
    show(plan({ people: [person({ retireAge: 55 }), person({ id: "b", name: "Sam", salary: 0 })] }));
    expect(screen.queryByRole("slider", { name: "Retirement age" })).toBeNull();
    expect(screen.getAllByRole("slider", { name: "Social Security claiming age" })).toHaveLength(2);
  });

  it("leaves out controls that no longer do anything for someone", () => {
    const at = (birthYear: number) => person({ birthYear, retireAge: 72, claimAge: 67 });
    const { unmount } = render(<ScenarioPanel plan={plan({ people: [at(1960)] })} overrides={{}} onChange={vi.fn()} onClose={vi.fn()} {...unused} />);
    expect(group("Alex").getAllByRole("slider").map((s) => s.getAttribute("aria-label"))).toEqual(["Retirement age"]);
    unmount();

    // 65 this year: on Medicare, not yet claiming.
    render(<ScenarioPanel plan={plan({ people: [at(1962)] })} overrides={{}} onChange={vi.fn()} onClose={vi.fn()} {...unused} />);
    expect(group("Alex").getAllByRole("slider").map((s) => s.getAttribute("aria-label"))).toEqual([
      "Retirement age",
      "Social Security claiming age",
    ]);
  });

  it.each([[1967, 62], [1964, 63], [1961, 66], [1958, 69]])(
    "never offers a claiming age already behind someone born in %i",
    (birthYear, earliest) => {
      const { onChange } = show(plan({ people: [person({ birthYear, retireAge: 72, claimAge: 70 })] }));
      const claiming = "Social Security claiming age";
      expect(range(slider(claiming))).toEqual([earliest, 70, 1]);
      type(field(claiming), String(earliest - 1));
      expect(onChange).not.toHaveBeenCalled();
      type(field(claiming), String(earliest));
      expect(onChange).toHaveBeenLastCalledWith({ people: { a: { claimAge: earliest } } });
    },
  );

  it("hides the savings controls when nobody is working", () => {
    const retired = person({ birthYear: 1957 });
    const atHome = person({ id: "b", name: "Sam", birthYear: 1970, salary: 0 });
    show(plan({ people: [retired, atHome] }));
    expect(screen.queryByRole("slider", { name: "Extra saved per month" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop contributing today" })).toBeNull();
    expect(slider("Yearly spending")).toBeTruthy();
  });

  it("keeps the savings controls while anyone still works", () => {
    show(plan({ people: [person({ birthYear: 1957 }), sam] }));
    expect(slider("Extra saved per month")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop contributing today" })).toBeTruthy();
  });

  it("leaves out a person with nothing to change", () => {
    show(plan({ people: [alex, person({ id: "b", name: "Sam", birthYear: 1950, salary: 0 })] }));
    expect(screen.queryByRole("group", { name: "Sam" })).toBeNull();
  });

  it("keeps the retirement age control when the scenario retires someone today", () => {
    show(plan());
    const age = slider("Retirement age", group("Alex"));
    type(age, "60");
    expect(slider("Retirement age", group("Alex")).value).toBe("60");
  });

  it("keeps the last valid amount while a field is empty or out of range", () => {
    const { onChange } = show(plan());
    const spending = field("Yearly spending");
    type(spending, "$50,000");
    expect(onChange).toHaveBeenLastCalledWith({ annualSpending: 50_000 });

    onChange.mockClear();
    for (const text of ["", "5", "abc", "900000"]) {
      type(spending, text);
      expect(spending.value).toBe(text);
      expect(spending.getAttribute("aria-invalid")).toBe("true");
    }
    expect(onChange).not.toHaveBeenCalled();
    expect(slider("Yearly spending").value).toBe("50000");
    expect(screen.getByText("Enter $10,000 to $300,000.")).toBeTruthy();

    fireEvent.blur(spending);
    expect(spending.value).toBe("$50,000");
    expect(spending.getAttribute("aria-invalid")).toBeNull();
  });

  it("takes only whole ages", () => {
    const { onChange } = show(plan({ people: [alex] }));
    type(field("Retirement age"), "64.5");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText("Enter a whole number, 60 to 75.")).toBeTruthy();
  });

  it("fills in the preset when the Social Security cut is switched on, and clears it when off", () => {
    const { onChange } = show(plan({ ssCutStartYear: 2040 }));
    const cut = () => screen.getByRole("checkbox", { name: "Cut Social Security" });
    expect(screen.queryByRole("slider", { name: "Cut" })).toBeNull();

    fireEvent.click(cut());
    expect(onChange).toHaveBeenLastCalledWith({ ssCutPercent: 22, ssCutStartYear: 2033 });
    type(field("First year of the cut"), "2036");
    expect(onChange).toHaveBeenLastCalledWith({ ssCutPercent: 22, ssCutStartYear: 2036 });

    fireEvent.click(cut());
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("switches a cut in the plan off, and back to the plan's own", () => {
    const { onChange } = show(plan({ ssCutPercent: 30, ssCutStartYear: 2035 }));
    const cut = screen.getByRole("checkbox", { name: "Cut Social Security" });
    fireEvent.click(cut);
    expect(onChange).toHaveBeenLastCalledWith({ ssCutPercent: 0 });
    fireEvent.click(cut);
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("keeps the cut's controls open at 0 percent", () => {
    show(plan(), { ssCutPercent: 22 });
    type(slider("Cut"), "0");
    expect(slider("Cut").value).toBe("0");
    press("Reset");
    expect(screen.queryByRole("slider", { name: "Cut" })).toBeNull();
  });

  it("drops the cut's year at 0 percent, and brings the usual one back above it", () => {
    const { onChange } = show(plan({ ssCutStartYear: 2020 }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Cut Social Security" }));
    expect(onChange).toHaveBeenLastCalledWith({ ssCutPercent: 22, ssCutStartYear: 2033 });
    type(slider("Cut"), "0");
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(field("First year of the cut").disabled).toBe(true);
    type(slider("Cut"), "10");
    expect(onChange).toHaveBeenLastCalledWith({ ssCutPercent: 10, ssCutStartYear: 2033 });
  });

  it("switches each dated item", () => {
    const items = [item({ id: "i1", name: "New roof" }), item({ id: "i2", name: "Pension", enabled: false })];
    const { onChange } = show(plan({ items }));
    fireEvent.click(screen.getByRole("checkbox", { name: "New roof" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pension" }));
    expect(onChange).toHaveBeenLastCalledWith({ items: { i1: false, i2: true } });
  });

  it("stops contributions, which switches off extra savings, and keeps other changes", () => {
    const { onChange } = show(plan(), { annualSpending: 50_000 });
    press("Stop contributing today");
    expect(onChange).toHaveBeenLastCalledWith({ annualSpending: 50_000, stopContributing: true });
    expect(slider("Extra saved per month").disabled).toBe(true);
    expect(field("Extra saved per month").disabled).toBe(true);
    expect(screen.getByText("Not used while contributions are stopped.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop contributing today" }).getAttribute("aria-pressed")).toBe("true");

    press("Stop contributing today");
    expect(onChange).toHaveBeenLastCalledWith({ annualSpending: 50_000 });
    expect(slider("Extra saved per month").disabled).toBe(false);
  });

  it("resets every change", () => {
    const { onChange } = show(plan(), { annualSpending: 50_000, people: { a: { claimAge: 70 } } });
    press("Reset");
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(field("Yearly spending").value).toBe("$60,000");
  });

  it("closes on Escape from anywhere on the page, but not from under a dialog", () => {
    const { onClose } = show(plan());
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    dialog.remove();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    press("Close");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("leaves focus alone when the page redraws", () => {
    const { rerender } = show(plan());
    const spending = field("Yearly spending");
    spending.focus();
    rerender();
    expect(document.activeElement).toBe(spending);
  });
});

describe("saving from ScenarioPanel", () => {
  const cheap: ScenarioDTO = { id: "s1", name: "Cheap", overrides: { annualSpending: 50_000 }, createdByName: null, updatedAt: "v1" };
  const name = () => field("Scenario name");

  it("saves a new scenario without what the plan already has or has lost", async () => {
    const { onSaved } = show(plan(), { annualSpending: 50_000, expectedReturn: 7, items: { gone: false } });
    type(name(), "  Cheap  ");
    press("Save");
    await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith(
        { id: "new", name: "Cheap", updatedAt: "v2" },
        { annualSpending: 50_000 },
      ));
    expect(actions.saveScenarioAction).toHaveBeenCalledExactlyOnceWith(null, {
      name: "Cheap",
      overrides: { annualSpending: 50_000 },
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Saved.")).toBeTruthy();
    expect(name().value).toBe("Cheap");

    type(field("Yearly spending"), "40000");
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("saves over the open scenario, or beside it", async () => {
    show(plan(), cheap.overrides, { saved: [cheap], open: cheap });
    expect(name().value).toBe("Cheap");
    press("Save");
    await screen.findByText("Saved.");
    expect(actions.saveScenarioAction).toHaveBeenLastCalledWith({ id: "s1", updatedAt: "v1" }, { name: "Cheap", overrides: cheap.overrides });

    type(name(), "Cheaper");
    press("Save as new");
    await screen.findByText("Saved.");
    expect(actions.saveScenarioAction).toHaveBeenLastCalledWith(null, { name: "Cheaper", overrides: cheap.overrides });
  });

  it("keeps the name and says why when a save fails", async () => {
    actions.saveScenarioAction.mockResolvedValue({ ok: false, error: "You already have a scenario with that name." });
    const { onSaved } = show(plan(), { annualSpending: 50_000 });
    type(name(), "Cheap");
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toBe("You already have a scenario with that name.");
    expect(name().value).toBe("Cheap");
    expect(onSaved).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("sends the version it was last given, so two saves in a row both work", async () => {
    show(plan(), cheap.overrides, { saved: [cheap], open: cheap });
    press("Save");
    await screen.findByText("Saved.");
    press("Save");
    await waitFor(() => expect(actions.saveScenarioAction).toHaveBeenCalledTimes(2));
    expect(actions.saveScenarioAction.mock.lastCall![0]).toEqual({ id: "new", updatedAt: "v2" });
  });

  it("says the demo saves nothing", async () => {
    actions.saveScenarioAction.mockResolvedValue({ ok: true, data: null });
    const { onSaved } = show(plan(), { annualSpending: 50_000 });
    type(name(), "Cheap");
    press("Save");
    expect(await screen.findByText("This is a demo, so nothing is saved.")).toBeTruthy();
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(name().value).toBe("Cheap");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("starts from a saved scenario or the plan", () => {
    const { onChange } = show(plan(), {}, { saved: [cheap] });
    const start = screen.getByRole("combobox", { name: "Start from" });
    fireEvent.change(start, { target: { value: "s1" } });
    expect(onChange).toHaveBeenLastCalledWith(cheap.overrides);
    expect(name().value).toBe("Cheap");
    fireEvent.change(start, { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(name().value).toBe("");
  });

  it("forgets the open scenario on Reset, so a save can't blank it", async () => {
    show(plan(), cheap.overrides, { saved: [cheap], open: cheap });
    press("Reset");
    expect(name().value).toBe("");
    type(name(), "Other");
    press("Save");
    await screen.findByText("Saved.");
    expect(actions.saveScenarioAction).toHaveBeenLastCalledWith(null, { name: "Other", overrides: {} });
  });

  it("offers to make the scenario the plan", () => {
    const { onApply } = show(plan(), { annualSpending: 50_000 });
    press("Make this the plan");
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it("lets view-only people start from a scenario, but not save or apply one", () => {
    const { onChange } = show(plan(), {}, { saved: [cheap], canManage: false });
    fireEvent.change(screen.getByRole("combobox", { name: "Start from" }), { target: { value: "s1" } });
    expect(onChange).toHaveBeenLastCalledWith(cheap.overrides);
    expect(screen.queryByRole("textbox", { name: "Scenario name" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Save|Make this the plan/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Reset" })).toBeTruthy();
  });
});
