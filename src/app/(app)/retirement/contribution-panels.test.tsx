/**
 * @vitest-environment jsdom
 */

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { buildAccountAdvice } from "@/lib/account-advice";
import { AccountAdvice } from "./AccountAdvice";
import { ContributionLog } from "./ContributionLog";

const push = vi.hoisted(() => vi.fn());
vi.mock("@/actions/retirement", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push }) }));

afterEach(cleanup);

it("picks the year of the contributions list from its own heading", () => {
  const show = (availableTaxYears: number[]) =>
    render(
      <ContributionLog
        accounts={[]}
        recentContributions={[]}
        currentMonthlyContribution={1}
        taxYear={2026}
        availableTaxYears={availableTaxYears}
        canManage
      />,
    );
  show([2026, 2025]);
  fireEvent.change(screen.getByLabelText("Tax year"), { target: { value: "2025" } });
  expect(push).toHaveBeenCalledWith("/retirement?tab=details&year=2025");
  cleanup();
  show([2026]);
  expect(screen.queryByLabelText("Tax year")).toBeNull();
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
