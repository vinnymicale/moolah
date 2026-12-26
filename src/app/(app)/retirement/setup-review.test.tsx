/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PersonDTO, PlanAccountDTO, PlanSettingsDTO } from "@/lib/queries/retirement-plan";
import { ReviewCard } from "./ReviewCard";
import { SetupWizard } from "./SetupWizard";

const actions = vi.hoisted(() => ({
  finishSetupAction: vi.fn(),
  confirmReviewAction: vi.fn(),
  savePlanSettingsAction: vi.fn(),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/actions/retirement-people", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const work: PlanAccountDTO = {
  id: "a1",
  name: "Work plan",
  type: "RETIREMENT",
  balance: 5_000,
  color: "#000",
  included: true,
  kind: "K401",
  isRoth: false,
  governmental: true,
  rothContributions: 0,
  ownerId: "p1",
  needsOwner: false,
  hasActiveSchedule: false,
};
const settings: PlanSettingsDTO = {
  annualSpending: 60_000,
  survivorSpendingPercent: 75,
  taxAllowancePercent: 10,
  healthcareGrowth: 1.5,
  ssCutPercent: 0,
  ssCutStartYear: 2033,
  expectedReturn: 7,
  inflationRate: 3,
  volatility: 12,
  planToAge: 95,
  partnerCoverage: true,
  filingStatus: "SINGLE",
};
const sam: PersonDTO = {
  id: "p1",
  name: "Sam",
  userId: "u1",
  isViewer: true,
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

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: RegExp, value: string, at = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[at], { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  actions.finishSetupAction.mockResolvedValue({ ok: true });
  actions.confirmReviewAction.mockResolvedValue({ ok: true });
});

describe("SetupWizard", () => {
  const clock = { now: 0 };
  beforeEach(() => {
    vi.spyOn(performance, "now").mockImplementation(() => clock.now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const show = () =>
    render(
      <SetupWizard
        view={{
          accounts: [work],
          members: [{ userId: "u1", name: "Sam" }],
          settings: null,
          spendingSuggestion: {
            months: 12,
            amount: 40_000,
            lines: [
              { key: "a", label: "Food", annual: 40_000, included: true, reason: null },
              { key: "b", label: "Mortgage", annual: 20_000, included: false, reason: "loan" },
              { key: "c", label: "Medical", annual: 3_000, included: false, reason: "health" },
            ],
          },
        }}
        viewerId="u1"
        matchedAccountIds={[]}
        todayISO="2026-12-25"
      />,
    );

  it("walks two people through to one save", async () => {
    show();
    expect(screen.getByLabelText("Name")).toHaveProperty("value", "Sam");
    press("Next");
    expect(screen.getByRole("alert").textContent).toBe("Enter a birth year.");

    press("Add another person");
    type(/^Name$/, "Alex", 1);
    for (const at of [0, 1]) {
      type(/^Birth year$/, "1990", at);
      type(/^Yearly salary$/, "80,000", at);
      type(/^Monthly Social Security/, "2,000", at);
    }
    press("Next");

    press("Next");
    expect(screen.getByRole("alert").textContent).toBe("Choose who owns Work plan.");
    fireEvent.change(screen.getByLabelText("Owner"), { target: { value: "1" } });
    press("Next");

    fireEvent.click(screen.getByLabelText("Regular contribution"));
    type(/^Amount each time$/, "500");
    press("Next");

    // Food and the mortgage, not healthcare.
    expect(screen.getByLabelText("Yearly spending in retirement")).toHaveProperty("value", "60000");
    press("Next");
    // The second half of a double-click on Next.
    press("Finish setup");
    expect(actions.finishSetupAction).not.toHaveBeenCalled();
    clock.now += 1_000;
    press("Finish setup");

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.finishSetupAction).toHaveBeenCalledTimes(1);
    expect(actions.finishSetupAction.mock.calls[0][0]).toMatchObject({
      people: [{ name: "Sam", userId: "u1" }, { name: "Alex", userId: null }],
      accounts: [{ financialAccountId: "a1", owner: 1 }],
      schedules: [{ financialAccountId: "a1", amount: "500", startDate: "2026-12-25" }],
      matches: [],
    });
  });

  it("estimates each person's Social Security until they enter their own", () => {
    show();
    press("Add another person");
    const benefits = () => screen.getAllByLabelText<HTMLInputElement>(/^Monthly Social Security/).map((f) => f.value);
    for (const at of [0, 1]) {
      type(/^Birth year$/, "2004", at);
      type(/^Yearly salary$/, "60,000", at);
    }
    expect(benefits()).toEqual(["2350", "2350"]);
    type(/^Monthly Social Security/, "1,900", 1);
    for (const at of [0, 1]) type(/^Yearly salary$/, "184,500", at);
    expect(benefits()).toEqual(["4370", "1,900"]);
  });

  it("moves focus to the new step's heading, but not on load", () => {
    show();
    expect(document.activeElement).toBe(document.body);
    type(/^Birth year$/, "1990");
    type(/^Yearly salary$/, "80,000");
    type(/^Monthly Social Security/, "2,000");
    press("Next");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Accounts" }));
    press("Back");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "People" }));
  });
});

describe("ReviewCard", () => {
  const show = (over: object = {}, canManage = true) =>
    render(
      <ReviewCard
        view={{ people: [sam], accounts: [work], settings, spendingSource: "salary", ...over }}
        canManage={canManage}
      />,
    );

  it("lists the converted values and confirms them", async () => {
    show();
    expect(screen.getByText(/came from your salary/)).toBeTruthy();
    expect(screen.getByText(/401\(k\), Sam/)).toBeTruthy();
    expect(screen.getByText("Filing status").parentElement?.textContent).toContain("Single");
    expect(screen.getByRole("link", { name: "Add your partner" }).getAttribute("href")).toBe(
      "/retirement?tab=details#people",
    );
    press("Looks right");
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("says that loan payments found in transactions are part of the spending", () => {
    const note = /Loan payments found in your transactions are included\. If you add a loan as a cost with an end date, take it out of yearly spending\./;
    show({ spendingSource: "transactions" });
    expect(screen.getByText(note)).toBeTruthy();
    cleanup();
    show();
    expect(screen.queryByText(note)).toBeNull();
  });

  it("has no buttons for someone who can only view", () => {
    show({}, false);
    expect(screen.getByText("$60,000")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
});
