import { StatCard } from "@/components/ui-bits";
import { formatUSDWhole } from "@/lib/money";
import type { RetirementPageData } from "@/lib/queries/retirement";
import type { PlanSettingsDTO, RetirementPlanView } from "@/lib/queries/retirement-plan";
import { AccountAdvice } from "./AccountAdvice";
import { AccountSettingsCard } from "./AccountSettingsCard";
import { ContributionLimits } from "./ContributionLimits";
import { ContributionLog } from "./ContributionLog";
import { ContributionSchedules } from "./ContributionSchedules";
import { DatedItemsCard } from "./DatedItemsCard";
import { GrowthAttribution } from "./GrowthAttribution";
import { PeopleCard } from "./PeopleCard";
import { PlanSettingsCard } from "./PlanSettingsCard";

/** Everything the plan is worked out from, and the contributions behind it. */
export function DetailsTab({
  view,
  settings,
  thisYear,
  todayISO,
  data,
  canManage,
}: {
  view: RetirementPlanView;
  settings: PlanSettingsDTO;
  thisYear: number;
  todayISO: string;
  data: RetirementPageData;
  canManage: boolean;
}) {
  return (
    <>
      <div className="mb-5 grid gap-4 sm:grid-cols-2">
        <StatCard label="Retirement balance" value={formatUSDWhole(data.totalBalance)} />
        <StatCard
          label="Monthly contribution"
          value={formatUSDWhole(
            data.currentMonthlyContribution + data.currentMonthlyEmployerMatch,
          )}
          hint={
            data.currentMonthlyEmployerMatch > 0
              ? `${formatUSDWhole(data.currentMonthlyContribution)} yours + ${formatUSDWhole(data.currentMonthlyEmployerMatch)} match`
              : undefined
          }
          info="Employer match is included once a match formula is set, and counts toward the plan."
        />
      </div>

      <div className="card-columns">
        <PeopleCard
          people={view.people}
          items={view.items}
          members={view.members}
          filingStatus={view.settings?.filingStatus}
          thisYear={thisYear}
          canManage={canManage}
        />
        <AccountSettingsCard
          accounts={view.accounts}
          people={view.people}
          employerMatches={data.employerMatches}
          canManage={canManage}
        />
        <DatedItemsCard
          items={view.items}
          people={view.people}
          loanSuggestions={view.loanSuggestions}
          thisYear={thisYear}
          canManage={canManage}
        />
        <PlanSettingsCard
          settings={settings}
          spendingSuggestion={view.spendingSuggestion}
          canManage={canManage}
        />
        <ContributionLimits
          people={data.people}
          taxYear={data.currentTaxYear}
          accounts={data.accounts}
          ytdContributions={data.ytdContributions}
          availableTaxYears={data.availableTaxYears}
          canManage={canManage}
        />
        {data.people.map((p) => (
          <AccountAdvice
            key={p.personId}
            advice={p.advice}
            name={data.people.length > 1 ? p.name : undefined}
          />
        ))}
        {data.growth && <GrowthAttribution growth={data.growth} />}
        <ContributionSchedules
          people={data.people}
          schedules={data.contributionSchedules}
          accounts={view.accounts}
          employerMatches={data.employerMatches}
          todayISO={todayISO}
          canManage={canManage}
        />
        <ContributionLog
          accounts={data.accounts}
          recentContributions={data.recentContributions}
          currentMonthlyContribution={data.currentMonthlyContribution}
          people={data.people}
          taxYear={data.currentTaxYear}
          canManage={canManage}
        />
      </div>
    </>
  );
}
