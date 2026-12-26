/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PersonDTO, PlanSettingsDTO } from "@/lib/queries/retirement-plan";
import { item } from "@/lib/retirement-plan/fixtures";
import { PeopleCard } from "./PeopleCard";
import { PlanSettingsCard } from "./PlanSettingsCard";

const actions = vi.hoisted(() => ({
  savePersonAction: vi.fn(),
  deletePersonAction: vi.fn(),
  savePlanSettingsAction: vi.fn(),
}));
vi.mock("@/actions/retirement-people", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const sam: PersonDTO = {
  id: "sam",
  name: "Sam",
  userId: "u1",
  isViewer: true,
  birthYear: 1990,
  retireAge: 65,
  salary: 80_000,
  salaryGrowthRate: 0,
  ssMonthlyAtFra: 2_000,
  ssStopWorkAge: 55,
  ssStopWorkMonthly: 1_500,
  claimAge: 67,
  healthcarePre65: 18_000,
  healthcareFrom65: 7_500,
  hsaFamily: false,
};
const alex: PersonDTO = { ...sam, id: "alex", name: "Alex", userId: null, isViewer: false };
const members = [
  { userId: "u1", name: "Sam's login" },
  { userId: "u2", name: "Alex's login" },
];
const settings: PlanSettingsDTO = {
  annualSpending: 60_000,
  survivorSpendingPercent: 75,
  taxAllowancePercent: 10,
  healthcareGrowth: 1.5,
  ssCutPercent: 0,
  ssCutStartYear: 2020,
  expectedReturn: 7,
  inflationRate: 3,
  volatility: 12,
  planToAge: 95,
  partnerCoverage: true,
  filingStatus: "SINGLE",
};

const focusedName = () => document.activeElement?.getAttribute("aria-label");
const benefit = () => screen.getByLabelText<HTMLInputElement>("Monthly benefit at full retirement age");
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  actions.savePersonAction.mockResolvedValue({ ok: true, data: { id: "sam" } });
  actions.savePlanSettingsAction.mockResolvedValue({ ok: true });
});

describe("PeopleCard", () => {
  it("shows values and no controls to someone who can't edit", () => {
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex]} members={members} canManage={false} />);
    expect(screen.getAllByText("$80,000")).toHaveLength(2);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("sends cleared stop-work fields as null", async () => {
    render(<PeopleCard thisYear={2026} items={[]} people={[sam]} members={members} canManage />);
    press("Edit Sam");
    fireEvent.change(screen.getByLabelText(/^Age you stop working/), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText(/^Monthly benefit if you stop/), { target: { value: "" } });
    press("Save");
    await waitFor(() => expect(actions.savePersonAction).toHaveBeenCalled());
    expect(actions.savePersonAction).toHaveBeenCalledWith(
      "sam",
      expect.objectContaining({ userId: "u1", ssStopWorkAge: null, ssStopWorkMonthly: null }),
    );
  });

  it("says that adding a second person switches a single plan to joint", () => {
    const note = /changes the filing status to married filing jointly/;
    const open = (people: (typeof sam)[], filingStatus: "SINGLE" | "HEAD_OF_HOUSEHOLD") => {
      render(<PeopleCard thisYear={2026} items={[]} people={people} members={members} filingStatus={filingStatus} canManage />);
      press("Add a person");
    };
    open([sam], "SINGLE");
    expect(screen.getByText(note)).toBeTruthy();
    cleanup();
    open([sam], "HEAD_OF_HOUSEHOLD");
    expect(screen.queryByText(note)).toBeNull();
    cleanup();
    open([sam, alex], "SINGLE");
    expect(screen.queryByText(note)).toBeNull();
  });

  it("fills in a new person's Social Security from their salary", async () => {
    render(<PeopleCard thisYear={2026} items={[]} people={[sam]} members={members} canManage />);
    press("Add a person");
    fireEvent.change(screen.getByLabelText("Birth year"), { target: { value: "2004" } });
    expect(benefit().value).toBe("");
    fireEvent.change(screen.getByLabelText("Yearly salary"), { target: { value: "60,000" } });
    expect(benefit().value).toBe("2350");
    expect(screen.getByText(/^Estimated from the salary/)).toBeTruthy();
    press("Save");
    await waitFor(() => expect(actions.savePersonAction).toHaveBeenCalled());
    expect(actions.savePersonAction).toHaveBeenCalledWith(null, expect.objectContaining({ ssMonthlyAtFra: "2350" }));
  });

  it("offers the estimate beside a saved benefit without replacing it", () => {
    const saved = { ...sam, birthYear: 2004, salary: 60_000, ssMonthlyAtFra: 0 };
    render(<PeopleCard thisYear={2026} items={[]} people={[saved]} members={members} canManage />);
    press("Edit Sam");
    fireEvent.change(screen.getByLabelText("Yearly salary"), { target: { value: "184,500" } });
    expect(benefit().value).toBe("0");
    press("Use our estimate, $4,370");
    expect(benefit().value).toBe("4370");
    expect(screen.queryByRole("button", { name: /estimate/ })).toBeNull();
  });

  it("offers only logins nobody else has", () => {
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex]} members={members} canManage />);
    press("Edit Alex");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["No login", "Alex's login"]);
  });

  it("shows why a save was refused and keeps what was typed", async () => {
    actions.savePersonAction.mockResolvedValue({ ok: false, error: "Birth year can't be in the future." });
    render(<PeopleCard thisYear={2026} items={[]} people={[sam]} members={members} canManage />);
    press("Edit Sam");
    fireEvent.change(screen.getByLabelText("Birth year"), { target: { value: "2999" } });
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toBe("Birth year can't be in the future.");
    expect((screen.getByLabelText("Birth year") as HTMLInputElement).value).toBe("2999");
  });

  it("can't remove the only person", () => {
    render(<PeopleCard thisYear={2026} items={[]} people={[sam]} members={members} canManage />);
    expect(screen.queryByRole("button", { name: "Delete Sam" })).toBeNull();
  });

  it("focuses the first field, then the button that opened the form", async () => {
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex]} members={members} canManage />);
    press("Edit Alex");
    expect((document.activeElement as HTMLInputElement).value).toBe("Alex");
    press("Cancel");
    expect(focusedName()).toBe("Edit Alex");
    press("Edit Alex");
    press("Save");
    await waitFor(() => expect(focusedName()).toBe("Edit Alex"));
    press("Add a person");
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    press("Cancel");
    expect(document.activeElement?.textContent).toBe("Add a person");
  });

  it("focuses the heading after a delete", async () => {
    actions.deletePersonAction.mockResolvedValue({ ok: true });
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex]} members={members} canManage />);
    press("Delete Alex");
    press("Confirm delete Alex");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "People" })));
  });

  it("says which dated items go with a person before deleting them", async () => {
    actions.deletePersonAction.mockResolvedValue({ ok: true });
    const items = [
      item({ id: "1", name: "Pension", personId: "alex" }),
      item({ id: "2", name: "Rental", personId: "alex" }),
      item({ id: "3", name: "Mortgage" }),
    ];
    render(<PeopleCard thisYear={2026} items={items} people={[sam, alex]} members={members} canManage />);
    press("Delete Alex");
    const dialog = within(screen.getByRole("dialog", { name: "Delete Alex?" }));
    expect(dialog.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Pension", "Rental"]);
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(focusedName()).toBe("Delete Alex");
    expect(actions.deletePersonAction).not.toHaveBeenCalled();

    press("Delete Alex");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "People" })));
    expect(actions.deletePersonAction).toHaveBeenCalledExactlyOnceWith("alex");
    expect(screen.queryByRole("dialog")).toBeNull();

    press("Delete Sam");
    expect(screen.getByRole("button", { name: "Confirm delete Sam" })).toBeTruthy();
  });

  it("leaves focus alone when a save or delete finishes after someone has moved on", async () => {
    let finishSave: (result: unknown) => void = () => {};
    let finishDelete: (result: unknown) => void = () => {};
    actions.savePersonAction.mockReturnValue(new Promise((resolve) => (finishSave = resolve)));
    actions.deletePersonAction.mockReturnValue(new Promise((resolve) => (finishDelete = resolve)));
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex, { ...alex, id: "kim", name: "Kim" }]} members={members} canManage />);

    press("Edit Sam");
    press("Save");
    press("Edit Alex");
    const typing = document.activeElement;
    expect((typing as HTMLInputElement).value).toBe("Alex");
    finishSave({ ok: true, data: { id: "sam" } });
    await screen.findByRole("button", { name: "Edit Sam" });
    expect(document.activeElement).toBe(typing);

    screen.getByRole("button", { name: "Delete Kim" }).focus();
    press("Delete Kim");
    press("Confirm delete Kim");
    screen.getByLabelText("Birth year").focus();
    await act(async () => finishDelete({ ok: true }));
    expect(document.activeElement).toBe(screen.getByLabelText("Birth year"));
  });

  // Safari doesn't focus a clicked button, so nothing on the page has focus when the delete is sent.
  it("leaves focus alone after a delete that started with nothing focused", async () => {
    let finishDelete: (result: unknown) => void = () => {};
    actions.deletePersonAction.mockReturnValue(new Promise((resolve) => (finishDelete = resolve)));
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex]} members={members} canManage />);
    press("Delete Alex");
    press("Confirm delete Alex");
    expect(document.activeElement).toBe(document.body);
    press("Edit Sam");
    const typing = document.activeElement;
    expect(typing).toBe(screen.getByLabelText("Name"));
    await act(async () => finishDelete({ ok: true }));
    expect(document.activeElement).toBe(typing);
  });

  it("goes to the heading when focus is elsewhere in the row being deleted", async () => {
    let finishDelete: (result: unknown) => void = () => {};
    actions.deletePersonAction.mockReturnValue(new Promise((resolve) => (finishDelete = resolve)));
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex]} members={members} canManage />);
    screen.getByRole("button", { name: "Delete Alex" }).focus();
    press("Delete Alex");
    press("Confirm delete Alex");
    screen.getByRole("button", { name: "Edit Alex" }).focus();
    await act(async () => finishDelete({ ok: true }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "People" }));
  });

  it("names two people apart when they share a name", () => {
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, { ...alex, name: "Sam", birthYear: 1962 }]} members={members} canManage />);
    expect(screen.getByRole("button", { name: "Edit Sam, born 1990" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Sam, born 1962" })).toBeTruthy();
  });

  it("keeps what was typed for one person when another's form opens", () => {
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex]} members={members} canManage />);
    press("Edit Sam");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Samantha" } });
    press("Edit Alex");
    const names = screen.getAllByLabelText("Name") as HTMLInputElement[];
    expect(names.map((n) => n.value)).toEqual(["Samantha", "Alex"]);
    expect(document.activeElement).toBe(names[1]);
  });

  it("says so when a save or delete never reaches the server", async () => {
    actions.savePersonAction.mockRejectedValue(new TypeError("Failed to fetch"));
    actions.deletePersonAction.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<PeopleCard thisYear={2026} items={[]} people={[sam, alex]} members={members} canManage />);
    press("Edit Sam");
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toMatch(/^That didn't go through/);
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    press("Cancel");
    press("Delete Alex");
    press("Confirm delete Alex");
    expect((await screen.findByRole("alert")).textContent).toMatch(/^That didn't go through/);
  });
});

describe("PlanSettingsCard", () => {
  it("shows values and no controls to someone who can't edit", () => {
    render(<PlanSettingsCard spendingSuggestion={null} settings={{ ...settings, annualSpending: null }} canManage={false} />);
    expect(screen.getByText("Not set")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  // A saved scenario can hold only a percentage and take its year from here.
  it("keeps the saved year while the cut is off", async () => {
    render(<PlanSettingsCard spendingSuggestion={null} settings={settings} canManage />);
    press("Edit plan settings");
    fireEvent.click(screen.getByLabelText("Plan for a Social Security cut"));
    fireEvent.click(screen.getByLabelText("Plan for a Social Security cut"));
    press("Save");
    await waitFor(() => expect(actions.savePlanSettingsAction).toHaveBeenCalled());
    expect(actions.savePlanSettingsAction).toHaveBeenCalledWith(
      expect.objectContaining({ ssCutPercent: 0, ssCutStartYear: 2020 }),
    );
  });

  it("focuses the first field, then the Edit button after a cancel or a save", async () => {
    render(<PlanSettingsCard spendingSuggestion={null} settings={settings} canManage />);
    press("Edit plan settings");
    expect(document.activeElement).toBe(screen.getByLabelText("Yearly spending in retirement"));
    press("Cancel");
    expect(focusedName()).toBe("Edit plan settings");
    press("Edit plan settings");
    press("Save");
    await waitFor(() => expect(focusedName()).toBe("Edit plan settings"));
  });

  it("says so when a save never reaches the server", async () => {
    actions.savePlanSettingsAction.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<PlanSettingsCard spendingSuggestion={null} settings={settings} canManage />);
    press("Edit plan settings");
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toMatch(/^That didn't go through/);
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("shows why a save was refused", async () => {
    actions.savePlanSettingsAction.mockResolvedValue({ ok: false, error: "The cut can't start before this year." });
    render(<PlanSettingsCard spendingSuggestion={null} settings={settings} canManage />);
    press("Edit plan settings");
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toBe("The cut can't start before this year.");
  });
});
