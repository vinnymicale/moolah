/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PersonDTO, PlanSettingsDTO } from "@/lib/queries/retirement-plan";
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

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  actions.savePersonAction.mockResolvedValue({ ok: true, data: { id: "sam" } });
  actions.savePlanSettingsAction.mockResolvedValue({ ok: true });
});

describe("PeopleCard", () => {
  it("shows values and no controls to someone who can't edit", () => {
    render(<PeopleCard people={[sam, alex]} members={members} canManage={false} />);
    expect(screen.getAllByText("$80,000")).toHaveLength(2);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("sends cleared stop-work fields as null", async () => {
    render(<PeopleCard people={[sam]} members={members} canManage />);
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

  it("offers only logins nobody else has", () => {
    render(<PeopleCard people={[sam, alex]} members={members} canManage />);
    press("Edit Alex");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["No login", "Alex's login"]);
  });

  it("shows why a save was refused and keeps what was typed", async () => {
    actions.savePersonAction.mockResolvedValue({ ok: false, error: "Birth year can't be in the future." });
    render(<PeopleCard people={[sam]} members={members} canManage />);
    press("Edit Sam");
    fireEvent.change(screen.getByLabelText("Birth year"), { target: { value: "2999" } });
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toBe("Birth year can't be in the future.");
    expect((screen.getByLabelText("Birth year") as HTMLInputElement).value).toBe("2999");
  });

  it("can't remove the only person", () => {
    render(<PeopleCard people={[sam]} members={members} canManage />);
    expect(screen.queryByRole("button", { name: "Delete Sam" })).toBeNull();
  });
});

describe("PlanSettingsCard", () => {
  it("shows values and no controls to someone who can't edit", () => {
    render(<PlanSettingsCard settings={{ ...settings, annualSpending: null }} canManage={false} />);
    expect(screen.getByText("Not set")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  // The saved year is hidden while the cut is off, and one in the past is refused.
  it("saves with the cut off even when the saved year has passed", async () => {
    render(<PlanSettingsCard settings={settings} canManage />);
    press("Edit plan settings");
    press("Save");
    await waitFor(() => expect(actions.savePlanSettingsAction).toHaveBeenCalled());
    const sent = actions.savePlanSettingsAction.mock.calls[0][0];
    expect(sent.ssCutPercent).toBe(0);
    expect(sent.ssCutStartYear).toBeGreaterThanOrEqual(new Date().getUTCFullYear());
  });

  it("shows why a save was refused", async () => {
    actions.savePlanSettingsAction.mockResolvedValue({ ok: false, error: "The cut can't start before this year." });
    render(<PlanSettingsCard settings={settings} canManage />);
    press("Edit plan settings");
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toBe("The cut can't start before this year.");
  });
});
