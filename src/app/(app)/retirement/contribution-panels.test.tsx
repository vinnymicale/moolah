/**
 * @vitest-environment jsdom
 */

import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { buildAccountAdvice } from "@/lib/account-advice";
import type { RetirementAccountDTO, YtdContributionDTO } from "@/lib/queries/retirement";
import { AccountAdvice } from "./AccountAdvice";
import { ContributionLimits } from "./ContributionLimits";
import { ContributionLog } from "./ContributionLog";
import { YtdContributionForm } from "./YtdContributionForm";

const actions = vi.hoisted(() => ({
  saveYtdContributionsAction: vi.fn(),
  clearYtdContributionsAction: vi.fn(),
  createContributionAction: vi.fn(),
  deleteContributionAction: vi.fn(),
}));
vi.mock("@/actions/retirement", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const account = (id: string): RetirementAccountDTO => ({
  id,
  name: id,
  type: "RETIREMENT",
  balance: 1,
  color: "#000",
  isIra: false,
});
const total = (financialAccountId: string, amount: number): YtdContributionDTO => ({
  financialAccountId,
  source: "EMPLOYEE_PRETAX",
  amount,
});
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const pretax = () => screen.getByLabelText("Pre-tax") as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  actions.saveYtdContributionsAction.mockResolvedValue({ ok: true });
});

function showForm(accounts: string[], ytdContributions: YtdContributionDTO[]) {
  const form = (ids: string[]) => (
    <YtdContributionForm
      accounts={ids.map(account)}
      ytdContributions={ytdContributions}
      year={2026}
      usesYtdOverride
      canManage
    />
  );
  const { rerender } = render(form(accounts));
  press("Edit 2026 totals");
  return (ids: string[]) => rerender(form(ids));
}

it("starts YTD totals on an account it offers, even when an older one has totals", async () => {
  showForm(["Work", "Roth"], [total("Archived", 9_000), total("Roth", 500)]);
  expect((screen.getByLabelText("Account") as HTMLSelectElement).value).toBe("Roth");
  expect(pretax().value).toBe("500");
  press("Save 2026 totals");
  await waitFor(() => expect(actions.saveYtdContributionsAction).toHaveBeenCalled());
  expect(actions.saveYtdContributionsAction.mock.lastCall![0].financialAccountId).toBe("Roth");
});

it("moves to an account still on offer when the chosen one leaves the plan", async () => {
  const offer = showForm(["Work", "Roth"], [total("Roth", 500)]);
  offer(["Work"]);
  expect(pretax().value).toBe("");
  fireEvent.change(pretax(), { target: { value: "70" } });
  press("Save 2026 totals");
  await waitFor(() => expect(actions.saveYtdContributionsAction).toHaveBeenCalled());
  expect(actions.saveYtdContributionsAction.mock.lastCall![0]).toMatchObject({
    financialAccountId: "Work",
    entries: expect.arrayContaining([{ source: "EMPLOYEE_PRETAX", amount: "70" }]),
  });
});

it("drops one year's totals when another year is picked", () => {
  const card = (taxYear: number, ytdContributions: YtdContributionDTO[]) => (
    <ContributionLimits
      people={[]}
      taxYear={taxYear}
      accounts={[account("Work")]}
      ytdContributions={ytdContributions}
      availableTaxYears={[2026, 2025]}
      canManage
    />
  );
  const { rerender } = render(card(2026, [total("Work", 500)]));
  press("Enter 2026 totals");
  fireEvent.change(pretax(), { target: { value: "900" } });
  rerender(card(2025, [total("Work", 70)]));
  press("Enter 2025 totals");
  expect(pretax().value).toBe("70");
});

it("names whose log entries don't count, unless there is only one person", () => {
  const show = (people: { name: string; entered: boolean }[]) => {
    cleanup();
    render(
      <ContributionLog
        accounts={[]}
        recentContributions={[]}
        currentMonthlyContribution={1}
        people={people.map(({ name, entered }) => ({ name, limits: { usesYtdOverride: entered } }))}
        taxYear={2026}
        canManage
      />,
    );
    return screen.queryByText(/YTD totals/)?.textContent;
  };
  expect(show([{ name: "Sam", entered: true }])).toMatch(/^Your 2026 contribution limits/);
  expect(show([{ name: "Sam", entered: true }, { name: "Alex", entered: false }])).toBe(
    "The 2026 contribution limits for Sam come from the YTD totals entered above, so entries here for Sam don't count toward them.",
  );
  expect(show([{ name: "Sam", entered: true }, { name: "Alex", entered: true }])).toContain("for Sam and Alex don't count");
  expect(show([{ name: "Sam", entered: false }, { name: "Alex", entered: false }])).toBeUndefined();
});

it("says when advice uses another year's figures", () => {
  const show = (taxYear: number) => {
    cleanup();
    const advice = buildAccountAdvice({
      age: 45,
      currentIncome: 80_000,
      retirementIncome: 50_000,
      filingStatus: "SINGLE",
      taxYear,
      annualContribution: 0,
      match: null,
      hasWorkplacePlan: true,
      hasIra: true,
    });
    render(<AccountAdvice advice={advice} />);
    return screen.queryByText("The app has no IRS limits for this year, so these are the nearest year's figures.");
  };
  expect(show(2024)).toBeTruthy();
  expect(show(2027)).toBeNull();
  expect(show(2028)).toBeTruthy();
});
