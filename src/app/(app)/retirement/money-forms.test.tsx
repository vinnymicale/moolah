/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { LoanSuggestion, PersonDTO, PlanAccountDTO } from "@/lib/queries/retirement-plan";
import type { SpendingLine } from "@/lib/retirement-plan/spending";
import type { SimItem } from "@/lib/retirement-plan/types";
import { AccountSettingsCard } from "./AccountSettingsCard";
import { DatedItemsCard } from "./DatedItemsCard";
import { SpendingPicker } from "./SpendingPicker";

const actions = vi.hoisted(() => ({
  saveAccountSettingsAction: vi.fn(),
  saveItemAction: vi.fn(),
  deleteItemAction: vi.fn(),
  saveEmployerMatchAction: vi.fn(),
}));
vi.mock("@/actions/retirement-people", () => actions);
vi.mock("@/actions/retirement", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const THIS_YEAR = 2026;

const sam: PersonDTO = {
  id: "sam",
  name: "Sam",
  userId: null,
  isViewer: false,
  birthYear: 1990,
  retireAge: 65,
  salary: 80_000,
  salaryGrowthRate: 0,
  ssMonthlyAtFra: 2_000,
  ssStopWorkAge: null,
  ssStopWorkMonthly: null,
  claimAge: 67,
  healthcarePre65: 18_000,
  healthcareFrom65: 7_500,
  hsaFamily: false,
};
const people = [sam, { ...sam, id: "alex", name: "Alex" }];

const k401: PlanAccountDTO = {
  id: "k401",
  name: "Work plan",
  type: "RETIREMENT",
  balance: 100_000,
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
const savings: PlanAccountDTO = {
  ...k401,
  id: "savings",
  name: "Rainy day",
  type: "SAVINGS",
  included: false,
  kind: "CASH",
  ownerId: null,
};

const pension: SimItem = {
  id: "pension",
  name: "Pension",
  kind: "income",
  annualAmount: 6_000,
  personId: "alex",
  start: { type: "age", age: 65 },
  end: { type: "never" },
  inflationLinked: false,
  affectsSavings: false,
  enabled: true,
};
const mortgage: LoanSuggestion = { accountId: "loan", name: "Mortgage", annualAmount: 24_000, endYear: 2041 };

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const checked = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).checked;
const ownerChoices = () =>
  within(screen.getByLabelText("Owner")).getAllByRole("option").map((o) => o.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  actions.saveAccountSettingsAction.mockResolvedValue({ ok: true });
  actions.saveItemAction.mockResolvedValue({ ok: true, data: { id: "x" } });
  actions.saveEmployerMatchAction.mockResolvedValue({ ok: true });
});

describe("AccountSettingsCard", () => {
  const show = (accounts: PlanAccountDTO[], canManage = true) =>
    render(
      <AccountSettingsCard
        accounts={accounts}
        people={people}
        employerMatches={[
          {
            financialAccountId: "k401",
            tiers: [
              { matchPercent: 100, upToPercentOfSalary: 3 },
              { matchPercent: 50, upToPercentOfSalary: 2 },
            ],
            annualCap: 4_000,
          },
        ]}
        canManage={canManage}
      />,
    );

  it("lists accounts needing an owner first, then included, then left out", () => {
    show([k401, savings, { ...k401, id: "lost", name: "Old plan", ownerId: null, needsOwner: true }]);
    expect([...document.querySelectorAll("h3")].map((h) => h.textContent)).toEqual([
      "Old plan",
      "Work plan",
      "Rainy day",
    ]);
    expect(screen.getByText("Old plan needs an owner.")).toBeTruthy();
  });

  it("shows values and no controls to someone who can't edit", () => {
    show([k401, savings], false);
    expect(
      screen.getByText("100% of the first 3%, then 50% of the next 2% of salary, up to $4,000 a year"),
    ).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("shows a match on any kind of account that has one", () => {
    show([{ ...k401, kind: "BROKERAGE" }, { ...k401, id: "b", name: "Other", kind: "BROKERAGE" }]);
    expect(screen.getAllByText("Employer match:")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Edit match for Work plan (Sam)" })).toBeTruthy();
  });

  it("doesn't call an account joint while asking for its owner", () => {
    show([{ ...k401, kind: "BROKERAGE", ownerId: null, needsOwner: true }]);
    expect(screen.getByText("Work plan needs an owner.")).toBeTruthy();
    expect(screen.getByText("Brokerage · No owner")).toBeTruthy();
  });

  it("offers joint ownership only for kinds that can be joint", () => {
    show([k401]);
    press("Edit Work plan (Sam)");
    expect(ownerChoices()).toEqual(["Sam", "Alex"]);
    type("Kind", "BROKERAGE");
    expect(ownerChoices()).toEqual(["Joint", "Sam", "Alex"]);
  });

  it("asks for an owner only while the account is in the plan", () => {
    show([{ ...k401, ownerId: null, needsOwner: true }]);
    press("Edit Work plan (No owner)");
    expect(ownerChoices()).toEqual(["Choose an owner", "Sam", "Alex"]);
    fireEvent.click(screen.getByLabelText("Include in the plan"));
    expect(ownerChoices()).toEqual(["No owner", "Sam", "Alex"]);
  });

  it("doesn't let a hidden, cleared field block the save", async () => {
    show([{ ...k401, kind: "ROTH_IRA" }]);
    press("Edit Work plan (Sam)");
    type("Contributed so far", "");
    type("Kind", "TRADITIONAL_IRA");
    press("Save");
    await waitFor(() => expect(actions.saveAccountSettingsAction).toHaveBeenCalled());
    expect(actions.saveAccountSettingsAction).toHaveBeenCalledWith(
      "k401",
      expect.objectContaining({ kind: "TRADITIONAL_IRA", personId: "sam", rothContributions: 0 }),
    );
  });

  it("names rows apart when the account and owner names match", () => {
    show([k401, { ...k401, id: "b", balance: 5 }, { ...k401, id: "c", balance: 5 }]);
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(names).toContain("Edit Work plan (Sam), 401(k), $100,000");
    expect(new Set(names).size).toBe(names.length);
  });

  it("names the owner in the match form", () => {
    show([k401]);
    press("Edit match for Work plan (Sam)");
    expect(screen.getByRole("form", { name: "Employer match for Work plan (Sam)" })).toBeTruthy();
  });

  it("saves every match tier, and no cap when it is cleared", async () => {
    show([k401]);
    press("Edit match for Work plan (Sam)");
    type("Yearly cap (optional)", "");
    press("Remove tier 1");
    press("Save");
    await waitFor(() => expect(actions.saveEmployerMatchAction).toHaveBeenCalled());
    expect(actions.saveEmployerMatchAction).toHaveBeenCalledWith({
      financialAccountId: "k401",
      tiers: [{ matchPercent: "50", upToPercentOfSalary: "2" }],
      annualCap: null,
    });
  });

  it("keeps what was typed in one row when another opens", () => {
    show([{ ...k401, kind: "ROTH_IRA" }, { ...k401, id: "b", name: "Other", kind: "BROKERAGE" }]);
    press("Edit Work plan (Sam)");
    type("Contributed so far", "1234");
    press("Edit Other (Sam)");
    expect((screen.getByLabelText("Contributed so far") as HTMLInputElement).value).toBe("1234");
  });

  it("shows why a save was refused, or that it never got through", async () => {
    actions.saveAccountSettingsAction.mockResolvedValueOnce({ ok: false, error: "It needs one owner." });
    show([k401]);
    press("Edit Work plan (Sam)");
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toBe("It needs one owner.");

    actions.saveAccountSettingsAction.mockRejectedValueOnce(new Error("offline"));
    press("Save");
    await waitFor(() => expect(screen.getByRole("alert").textContent).not.toBe("It needs one owner."));
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("focus when a saved row moves", () => {
  const card = (account: PlanAccountDTO) => (
    <AccountSettingsCard accounts={[account]} people={people} employerMatches={[]} canManage />
  );

  it("goes to the heading once the account has changed lists", async () => {
    const { rerender } = render(card(k401));
    press("Edit Work plan (Sam)");
    fireEvent.click(screen.getByLabelText("Include in the plan"));
    press("Save");
    await screen.findByRole("button", { name: "Edit Work plan (Sam)" });
    rerender(card({ ...k401, included: false }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Accounts" }));
  });
});

describe("DatedItemsCard", () => {
  const show = (items: SimItem[], loans: LoanSuggestion[] = [], canManage = true) =>
    render(
      <DatedItemsCard
        items={items}
        people={people}
        loanSuggestions={loans}
        thisYear={THIS_YEAR}
        canManage={canManage}
      />,
    );

  it("shows values and no controls to someone who can't edit", () => {
    show([pension], [mortgage], false);
    expect(screen.getByText("$6,000 a year")).toBeTruthy();
    expect(screen.getByText(/From when Alex turns 65, with no end\. Doesn't keep up with inflation\./)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("says when an item ends before it starts", () => {
    // Alex turns 65 in 2055.
    show([{ ...pension, end: { type: "year", year: 2054 } }]);
    expect(screen.getByText("This never applies")).toBeTruthy();
  });

  it("doesn't rule out an item that an earlier retirement would start in time", () => {
    show([
      { ...pension, id: "a", end: { type: "year", year: 2055 } },
      { ...pension, id: "b", start: { type: "retirement" }, end: { type: "year", year: 2040 } },
    ]);
    expect(screen.queryByText("This never applies")).toBeNull();
  });

  it("ticks savings for income lasting one year, but not on the way to a longer one", () => {
    show([]);
    press("Add income or a cost");
    type("Ends", "years");
    type("Number of years", "1");
    expect(checked("Affects savings now")).toBe(true);
    type("Number of years", "12");
    expect(checked("Affects savings now")).toBe(false);
    type("Number of years", "1");
    type("Income or cost", "cost");
    expect(checked("Affects savings now")).toBe(false);
  });

  it("leaves a one-year income that was saved unticked alone", () => {
    show([{ ...pension, end: { type: "years", count: 1 } }]);
    press("Edit Pension (Alex)");
    expect(checked("Affects savings now")).toBe(false);
  });

  it("leaves focus alone after a delete that finishes once someone has moved on", async () => {
    let finish: (result: unknown) => void = () => {};
    actions.deleteItemAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    show([pension]);
    press("Delete Pension (Alex)");
    press("Confirm delete Pension (Alex)");
    press("Add income or a cost");
    const typing = document.activeElement;
    expect(typing).toBe(screen.getByLabelText("Income or cost"));
    await act(async () => finish({ ok: true }));
    expect(document.activeElement).toBe(typing);
  });

  it("names rows apart when the item and person names match", () => {
    show([pension, { ...pension, id: "b", annualAmount: 9_000 }]);
    expect(screen.getByRole("button", { name: "Edit Pension (Alex), $6,000 a year" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Pension (Alex), $9,000 a year" })).toBeTruthy();
  });

  // A loan stops being offered once an item has its name.
  it("keeps a loan's name fixed while adding it, unless it is too long to save", () => {
    show([], [mortgage, { ...mortgage, accountId: "long", name: "L".repeat(61) }]);
    press("Add as a cost: Mortgage");
    expect(screen.queryByLabelText("Name")).toBeNull();
    press(`Add as a cost: ${"L".repeat(61)}`);
    expect(screen.getByLabelText("Name")).toBeTruthy();
  });

  it("warns about counting a loan twice, in the list and while adding it", () => {
    show([], [mortgage]);
    expect(screen.getByRole("heading", { name: "Loans you can add with an end date" })).toBeTruthy();
    expect(screen.getByText(/^If yearly spending includes a loan's payments, take them out/)).toBeTruthy();
    press("Add as a cost: Mortgage");
    expect(screen.getAllByText(/^If yearly spending includes/).map((p) => p.textContent)).toEqual([
      "If yearly spending includes these payments, take them out there, or they'll be counted twice.",
    ]);
  });

  it("doesn't mention loans when adding anything else", () => {
    show([], []);
    press("Add income or a cost");
    expect(screen.queryByText(/^If yearly spending includes/)).toBeNull();
  });

  it("opens a loan as a filled-in cost whose payment stays fixed", async () => {
    show([], [mortgage]);
    expect(screen.getByText("Mortgage: $24,000 a year until 2041")).toBeTruthy();
    press("Add as a cost: Mortgage");
    press("Save");
    await waitFor(() => expect(actions.saveItemAction).toHaveBeenCalled());
    expect(actions.saveItemAction).toHaveBeenCalledWith(null, {
      kind: "cost",
      name: "Mortgage",
      annualAmount: "24000",
      personId: null,
      start: { type: "year", year: "2026" },
      end: { type: "year", year: "2041" },
      inflationLinked: false,
      affectsSavings: false,
    });
  });
});

describe("SpendingPicker", () => {
  const line = (key: string, annual: number, reason: SpendingLine["reason"] = null): SpendingLine => ({
    key,
    label: key,
    annual,
    included: reason === null,
    reason,
  });
  const lines = [line("Food", 12_000), line("Doctor", 3_000, "health"), line("Rent", 24_000), line("Car loan", 6_000, "loan"), line("Roof", 9_000, "one-off")];
  const open = () => {
    const onUse = vi.fn();
    render(<SpendingPicker suggestion={{ months: 12, lines, amount: 36_000 }} onUse={onUse} />);
    press("Suggest from my transactions");
    return onUse;
  };

  it("groups lines by why they were left out", () => {
    open();
    const left = screen.getByRole("group", { name: "Left out because the plan counts it elsewhere" });
    expect(within(left).getAllByRole("checkbox")).toHaveLength(1);
    const loans = screen.getByRole("group", { name: "Loan payments" });
    expect(
      within(loans).getByText("Left out at first. Tick them here or add each loan as a cost with an end date, not both."),
    ).toBeTruthy();
    expect((within(loans).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    const large = screen.getByRole("group", { name: "Large one-off purchases" });
    expect(within(large).getAllByRole("checkbox")).toHaveLength(1);
  });

  // "Rent / Mortgage" is a default category, and it starts ticked because it may be rent.
  it("warns about a ticked line that may hold a loan", () => {
    const note = (label: string) => `If ${label} includes a loan you add as a cost with an end date, untick it here.`;
    const { unmount } = render(
      <SpendingPicker suggestion={{ months: 12, lines: [line("Rent / Mortgage", 24_000)], amount: 24_000 }} onUse={vi.fn()} />,
    );
    press("Suggest from my transactions");
    expect(screen.getByText(note("Rent / Mortgage"))).toBeTruthy();
    unmount();
    open();
    expect(screen.queryByText(/untick it here/)).toBeNull();
  });

  it("says the total is rounded", () => {
    open();
    expect(screen.getByText("Rounded to the nearest $500.")).toBeTruthy();
  });

  it("hands back the total of the ticked lines", () => {
    const onUse = open();
    fireEvent.click(screen.getByLabelText(/^Food/));
    fireEvent.click(screen.getByLabelText(/^Car loan/));
    press("Use this");
    expect(onUse).toHaveBeenCalledWith(30_000);
    expect(document.activeElement?.textContent).toBe("Suggest from my transactions");
  });
});
