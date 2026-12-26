/**
 * @vitest-environment jsdom
 */

import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { input, item, person } from "@/lib/retirement-plan/fixtures";
import type { ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import type { SimInput } from "@/lib/retirement-plan/types";
import { ScenarioPanel } from "./ScenarioPanel";

const alex = person({ healthcarePre65: 18_000 });
const sam = person({ id: "b", name: "Sam", birthYear: 1970 });
const plan = (over: Partial<SimInput> = {}) =>
  input({ people: [alex, sam], annualSpending: 60_000, expectedReturn: 7, ...over });

/** Keeps the overrides, as the page does, and reports each change. */
function show(basePlan: SimInput, initial: ScenarioOverrides = {}) {
  const onChange = vi.fn();
  const onClose = vi.fn();
  function Page() {
    const [overrides, setOverrides] = useState(initial);
    return (
      <ScenarioPanel
        plan={basePlan}
        overrides={overrides}
        onChange={(next) => {
          onChange(next);
          setOverrides(next);
        }}
        onClose={onClose}
      />
    );
  }
  const { rerender } = render(<Page />);
  return { onChange, onClose, rerender: () => rerender(<Page />) };
}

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
    const { unmount } = render(<ScenarioPanel plan={plan({ people: [at(1960)] })} overrides={{}} onChange={vi.fn()} onClose={vi.fn()} />);
    expect(group("Alex").getAllByRole("slider").map((s) => s.getAttribute("aria-label"))).toEqual(["Retirement age"]);
    unmount();

    // 65 this year: on Medicare, not yet claiming.
    render(<ScenarioPanel plan={plan({ people: [at(1962)] })} overrides={{}} onChange={vi.fn()} onClose={vi.fn()} />);
    expect(group("Alex").getAllByRole("slider").map((s) => s.getAttribute("aria-label"))).toEqual([
      "Retirement age",
      "Social Security claiming age",
    ]);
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
