/**
 * @vitest-environment jsdom
 */

import { expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ContributionScheduleDTO, RetirementAccountDTO } from "@/lib/queries/retirement";
import { ContributionSchedules } from "./ContributionSchedules";

const actions = vi.hoisted(() => ({ updateScheduleAction: vi.fn(), deleteScheduleAction: vi.fn() }));
vi.mock("@/actions/retirement", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const account: RetirementAccountDTO = {
  id: "k",
  name: "401(k)",
  type: "RETIREMENT",
  balance: 1,
  color: "#000000",
  isIra: false,
};
const schedule: ContributionScheduleDTO = {
  id: "s1",
  financialAccountId: "k",
  accountName: "401(k)",
  basis: "AMOUNT",
  amount: 550,
  percentOfSalary: 9.8,
  source: "EMPLOYEE_PRETAX",
  frequency: "MONTHLY",
  interval: 1,
  startDate: "2026-01-01",
  endDate: null,
  dayOfMonth: 1,
  weekday: null,
};

function show() {
  const schedules = [schedule, { ...schedule, id: "s2", amount: 100 }];
  render(<ContributionSchedules people={[]} schedules={schedules} accounts={[account]} canManage />);
  return screen.getAllByRole("button");
}

it("gives each Edit button its own name", () => {
  expect(show().map((b) => b.getAttribute("aria-label"))).toEqual([
    "Edit 401(k), Pre-tax, $550.00 monthly",
    "Edit 401(k), Pre-tax, $100.00 monthly",
  ]);
});

it("names schedules apart when they are otherwise the same", () => {
  render(
    <ContributionSchedules
      people={[]}
      schedules={[schedule, { ...schedule, id: "s2" }]}
      accounts={[account]}
      canManage
    />,
  );
  const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
  expect(new Set(names).size).toBe(2);
});

it("leaves focus alone after a delete that finishes once someone has moved on", async () => {
  let finish: (result: unknown) => void = () => {};
  actions.deleteScheduleAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const [first, second] = show();
  fireEvent.click(first);
  (document.activeElement as HTMLElement).blur();
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(second);
  const typing = document.activeElement;
  expect(typing?.tagName).toBe("SELECT");
  await act(async () => finish({ ok: true }));
  expect(document.activeElement).toBe(typing);
});

it("labels every field in the form", () => {
  fireEvent.click(show()[0]);
  for (const label of ["Account", "Set as", "Amount", "Type", "How often", "Repeat interval"]) {
    expect(screen.getByLabelText(label)).toBeTruthy();
  }
  fireEvent.change(screen.getByLabelText("Set as"), { target: { value: "PERCENT_OF_SALARY" } });
  expect(screen.getByLabelText("Percent of salary")).toBeTruthy();
});

it("says so when a save never reaches the server", async () => {
  actions.updateScheduleAction.mockRejectedValue(new TypeError("Failed to fetch"));
  fireEvent.click(show()[0]);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/^That didn't go through/);
  expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
});

it("moves focus into the form, back to its button, and to the heading after a delete", async () => {
  actions.updateScheduleAction.mockResolvedValue({ ok: true });
  actions.deleteScheduleAction.mockResolvedValue({ ok: true });
  const name = "Edit 401(k), Pre-tax, $550.00 monthly";
  const edit = () => screen.getByRole("button", { name });
  fireEvent.click(show()[0]);
  expect(document.activeElement).toBe(screen.getByLabelText("Account"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(edit());
  fireEvent.click(edit());
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(document.activeElement).toBe(edit()));
  fireEvent.click(edit());
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Contribution schedules" })),
  );
});
