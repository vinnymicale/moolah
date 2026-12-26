/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { run } from "@/lib/action-result";
import type { ContributionScheduleDTO, EmployerMatchDTO } from "@/lib/queries/retirement";
import type { PlanAccountDTO } from "@/lib/queries/retirement-plan";
import { scheduleSchema } from "@/lib/retirement-plan/inputs";
import { ContributionSchedules } from "./ContributionSchedules";

const actions = vi.hoisted(() => ({
  createScheduleAction: vi.fn(),
  updateScheduleAction: vi.fn(),
  deleteScheduleAction: vi.fn(),
}));
vi.mock("@/actions/retirement", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

// Not the browser's date, so a form that reads the clock fails.
const TODAY = "2031-03-04";

const account: PlanAccountDTO = {
  id: "k",
  name: "401(k)",
  type: "RETIREMENT",
  balance: 1,
  color: "#000000",
  included: true,
  kind: "K401",
  isRoth: false,
  governmental: true,
  rothContributions: 0,
  ownerId: "sam",
  needsOwner: false,
  hasActiveSchedule: true,
};
const brokerage: PlanAccountDTO = { ...account, id: "b", name: "Brokerage", kind: "BROKERAGE", ownerId: null };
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
  render(<ContributionSchedules employerMatches={[]} todayISO={TODAY} people={[]} schedules={schedules} accounts={[account]} canManage />);
  return screen.getAllByRole("button", { name: /^Edit / });
}

beforeEach(() => vi.clearAllMocks());

it("gives each Edit button its own name", () => {
  expect(show().map((b) => b.getAttribute("aria-label"))).toEqual([
    "Edit 401(k), Pre-tax, $550.00 monthly",
    "Edit 401(k), Pre-tax, $100.00 monthly",
  ]);
});

it("names schedules apart when they are otherwise the same", () => {
  render(
    <ContributionSchedules
        employerMatches={[]}
      todayISO={TODAY}
      people={[]}
      schedules={[schedule, { ...schedule, id: "s2" }]}
      accounts={[account]}
      canManage
    />,
  );
  const names = screen.getAllByRole("button", { name: /^Edit / }).map((b) => b.getAttribute("aria-label"));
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

describe("adding a schedule", () => {
  const open = (accounts: PlanAccountDTO[]) => {
    render(<ContributionSchedules employerMatches={[]} todayISO={TODAY} people={[]} schedules={[]} accounts={accounts} canManage />);
    fireEvent.click(screen.getByRole("button", { name: "Add a schedule" }));
  };
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const choices = () => within(screen.getByLabelText("Account")).getAllByRole("option") as HTMLOptionElement[];

  it("shows an empty card to someone who can add, and nothing to someone who can't", () => {
    const props = { todayISO: TODAY, people: [], schedules: [], accounts: [account] };
    const { rerender, container } = render(<ContributionSchedules employerMatches={[]} {...props} canManage />);
    expect(container.querySelector("#contributions")).toBeTruthy();
    expect(screen.getByText(/^No schedules yet\./)).toBeTruthy();
    rerender(<ContributionSchedules employerMatches={[]} {...props} canManage={false} />);
    expect(container.innerHTML).toBe("");
  });

  it("doesn't offer to add without an account to add to", () => {
    render(
      <ContributionSchedules employerMatches={[]} todayISO={TODAY} people={[]} schedules={[]} accounts={[{ ...account, included: false }]} canManage />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Include an account in the plan first/)).toBeTruthy();
  });

  it("shows the values but no way to add to someone who can't edit", () => {
    render(
      <ContributionSchedules employerMatches={[]} todayISO={TODAY} people={[]} schedules={[schedule]} accounts={[account]} canManage={false} />,
    );
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("offers only accounts in the plan", () => {
    open([account, brokerage, { ...account, id: "out", name: "Old plan", included: false }]);
    expect(choices().map((o) => o.textContent)).toEqual(["401(k)", "Brokerage"]);
  });

  it("saves a schedule that starts today", async () => {
    actions.createScheduleAction.mockResolvedValue({ ok: true });
    open([account]);
    expect(document.activeElement).toBe(screen.getByLabelText("Account"));
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    type("Amount", "250");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a schedule" })),
    );
    expect(actions.createScheduleAction).toHaveBeenCalledWith({
      financialAccountId: "k",
      basis: "AMOUNT",
      amount: "250",
      percentOfSalary: null,
      source: "EMPLOYEE_PRETAX",
      frequency: "MONTHLY",
      interval: "1",
      startDate: TODAY,
      endDate: null,
      dayOfMonth: null,
      weekday: null,
    });
  });

  it("follows the account's kind of money until someone chooses", () => {
    open([account, { ...account, id: "r", name: "Roth IRA", kind: "ROTH_IRA" }, brokerage]);
    const source = () => (screen.getByLabelText("Type") as HTMLSelectElement).value;
    type("Account", "r");
    expect(source()).toBe("EMPLOYEE_ROTH");
    type("Type", "ROLLOVER");
    type("Account", "b");
    expect(source()).toBe("ROLLOVER");
  });

  it("allows a percent of salary only for an account with an owner", () => {
    open([account, brokerage]);
    const percent = () => screen.getByRole("option", { name: "% of salary" }) as HTMLOptionElement;
    expect(percent().disabled).toBe(false);
    type("Account", "b");
    expect(percent().disabled).toBe(true);
    expect(screen.getByText("A percent of salary needs an account with one owner.")).toBeTruthy();
    type("Account", "k");
    type("Set as", "PERCENT_OF_SALARY");
    expect(choices().map((o) => o.disabled)).toEqual([false, true]);
  });

  it("says what is wrong with a blank or mistyped field, and keeps what was typed", async () => {
    actions.createScheduleAction.mockImplementation((input) => run(async () => void scheduleSchema.parse(input)));
    open([account]);
    const refusal = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      return (await screen.findByRole("alert")).textContent;
    };
    expect(await refusal()).toBe("Contribution must be an amount, like 1,200.");
    type("Amount", "250");
    type("Repeat interval", "");
    expect(await refusal()).toBe("Repeat interval must be a whole number from 1 to 52.");
    type("Repeat interval", "1");
    type("Set as", "PERCENT_OF_SALARY");
    expect(await refusal()).toBe("Percent must be greater than zero");
    type("Percent of salary", "six");
    expect(await refusal()).toBe("Percent must be a number, like 6.");
    type("Percent of salary", "101");
    expect(await refusal()).toBe("Percent cannot exceed 100");
    expect((screen.getByLabelText("Percent of salary") as HTMLInputElement).value).toBe("101");
  });

  it("says when a new schedule starts", () => {
    open([account]);
    expect(screen.getByText("Starts today and repeats from this day.")).toBeTruthy();
  });

  it("saves to the account on show when the chosen one leaves the plan", async () => {
    actions.createScheduleAction.mockResolvedValue({ ok: true });
    const card = (accounts: PlanAccountDTO[]) => (
      <ContributionSchedules employerMatches={[]} todayISO={TODAY} people={[]} schedules={[]} accounts={accounts} canManage />
    );
    const { rerender } = render(card([account, brokerage]));
    fireEvent.click(screen.getByRole("button", { name: "Add a schedule" }));
    type("Amount", "250");
    rerender(card([{ ...account, included: false }, brokerage]));
    expect((screen.getByLabelText("Account") as HTMLSelectElement).value).toBe("b");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(actions.createScheduleAction).toHaveBeenCalledWith(
        expect.objectContaining({ financialAccountId: "b", amount: "250", source: "AFTER_TAX" }),
      ),
    );
  });

  it("can't save once no account is left in the plan", () => {
    const card = (included: boolean) => (
      <ContributionSchedules
        employerMatches={[]}
        todayISO={TODAY}
        people={[]}
        schedules={[]}
        accounts={[{ ...account, included }]}
        canManage
      />
    );
    const { rerender, container } = render(card(true));
    fireEvent.click(screen.getByRole("button", { name: "Add a schedule" }));
    rerender(card(false));
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(container.querySelector("form")!);
    expect(actions.createScheduleAction).not.toHaveBeenCalled();
  });
});

it("keeps the account of a schedule that is no longer in the plan", () => {
  render(
    <ContributionSchedules
        employerMatches={[]}
      todayISO={TODAY}
      people={[]}
      schedules={[schedule]}
      accounts={[brokerage, { ...account, included: false }]}
      canManage
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Edit / }));
  expect((screen.getByLabelText("Account") as HTMLSelectElement).value).toBe("k");
});

it("goes back to a schedule's own account when the one chosen for it leaves the plan", async () => {
  actions.updateScheduleAction.mockResolvedValue({ ok: true });
  const card = (included: boolean) => (
    <ContributionSchedules
        employerMatches={[]}
      todayISO={TODAY}
      people={[]}
      schedules={[schedule]}
      accounts={[{ ...brokerage, included }, { ...account, id: "x", name: "Other" }, account]}
      canManage
    />
  );
  const { rerender } = render(card(true));
  fireEvent.click(screen.getByRole("button", { name: /^Edit / }));
  fireEvent.change(screen.getByLabelText("Account"), { target: { value: "b" } });
  rerender(card(false));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(actions.updateScheduleAction).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ financialAccountId: "k", startDate: "2026-01-01" }),
    ),
  );
});

describe("employer money beside a match formula", () => {
  const match = (matchPercent: number, financialAccountId = "k") => ({
    financialAccountId,
    tiers: [{ matchPercent, upToPercentOfSalary: 3 }],
    annualCap: null,
  });
  const note = () => screen.queryByText("The match formula is already counted. Use this only for other employer money.");
  const add = (employerMatches: EmployerMatchDTO[], over: Partial<PlanAccountDTO> = {}) => {
    render(
      <ContributionSchedules
        employerMatches={employerMatches}
        todayISO={TODAY}
        people={[]}
        schedules={[]}
        accounts={[{ ...account, ...over }]}
        canManage
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a schedule" }));
  };
  const pick = (source: string) => fireEvent.change(screen.getByLabelText("Type"), { target: { value: source } });

  it("says the formula is already counted, without blocking the save", () => {
    add([match(50)]);
    expect(note()).toBeNull();
    pick("EMPLOYER_MATCH");
    expect(note()).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
    pick("EMPLOYEE_ROTH");
    expect(note()).toBeNull();
  });

  it.each<[string, EmployerMatchDTO[], Partial<PlanAccountDTO>]>([
    ["the match is on another account", [match(50, "other")], {}],
    ["the formula matches nothing", [match(0)], {}],
    ["nobody owns the account, so its match isn't counted", [match(50)], { ownerId: null }],
  ])("stays quiet when %s", (_, matches, over) => {
    add(matches, over);
    pick("EMPLOYER_MATCH");
    expect(note()).toBeNull();
  });
});
