import { requirePageCapability } from "@/lib/household";
import { getRetirementPageData } from "@/lib/queries/retirement";
import { getRetirementPlanView } from "@/lib/queries/retirement-plan";
import { getDemoViewer } from "@/lib/demo-session";
import { userTodayISO } from "@/lib/user-tz";
import { PageHeader, EmptyState, StatCard } from "@/components/ui-bits";
import { formatUSDWhole } from "@/lib/money";
import { SetupWizard } from "./SetupWizard";
import { ReviewCard } from "./ReviewCard";
import { AnswerHeader } from "./AnswerHeader";
import { shownRetirement } from "./answer-copy";
import { BalanceChart } from "./BalanceChart";
import { PeopleCard } from "./PeopleCard";
import { PlanSettingsCard } from "./PlanSettingsCard";
import { AccountSettingsCard } from "./AccountSettingsCard";
import { DatedItemsCard } from "./DatedItemsCard";
import { ContributionLimits } from "./ContributionLimits";
import { GrowthAttribution } from "./GrowthAttribution";
import { AccountAdvice } from "./AccountAdvice";
import { ContributionSchedules } from "./ContributionSchedules";
import { ContributionLog } from "./ContributionLog";

const DEMO_MODE = process.env.DEMO_MODE === "true";

async function pageViewer() {
  if (DEMO_MODE) {
    const viewer = await getDemoViewer();
    return {
      householdId: viewer?.householdId ?? "",
      viewerId: viewer?.userId ?? null,
      canManage: true,
      canViewTransactions: true,
    };
  }
  const { householdId, userId, can } = await requirePageCapability("VIEW_RETIREMENT");
  return {
    householdId,
    viewerId: userId,
    canManage: can("MANAGE_RETIREMENT"),
    canViewTransactions: can("VIEW_TRANSACTIONS"),
  };
}

export default async function RetirementPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  const { householdId, viewerId, canManage, canViewTransactions } = await pageViewer();
  const today = await userTodayISO();
  const yearParam = Number((await searchParams).year);
  const [view, data] = await Promise.all([
    getRetirementPlanView({ householdId, todayISO: today, viewerId, canViewTransactions }),
    getRetirementPageData(householdId, today, Number.isInteger(yearParam) ? yearParam : undefined),
  ]);

  if (view.status === "no-accounts") {
    return (
      <div className="page-shell">
        <PageHeader title="Retirement" subtitle="Plan for the long game." />
        <EmptyState
          title="No retirement or investment accounts yet"
          description="Add a retirement or investment account and it'll show up here, ready to plan against."
          cta={{ href: "/accounts", label: "Go to accounts" }}
        />
      </div>
    );
  }

  const { input, answer, settings } = view;
  if (!input || !answer || !settings) {
    if (!canManage) {
      return (
        <div className="page-shell">
          <PageHeader title="Retirement" subtitle="Plan for the long game." />
          <div className="card p-5 text-sm">
            The retirement plan hasn&apos;t been set up yet. Ask someone who can edit it.
          </div>
        </div>
      );
    }
    return (
      <SetupWizard
        view={view}
        viewerId={viewerId}
        matchedAccountIds={data.employerMatches.map((m) => m.financialAccountId)}
        todayISO={today}
      />
    );
  }

  return (
    <div className="stagger page-shell">
      <PageHeader title="Retirement" subtitle="Plan for the long game." />

      {view.needsReview && <ReviewCard view={view} canManage={canManage} />}

      <AnswerHeader
        input={input}
        answer={answer}
        earlyAccess={view.earlyAccess}
        capped={view.capped.length > 0}
      />

      {view.bands.length > 0 && (
        <BalanceChart bands={view.bands} retireYear={shownRetirement(input, answer)?.year ?? null} />
      )}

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
        <PeopleCard people={view.people} members={view.members} canManage={canManage} />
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
          thisYear={input.startYear}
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
          accounts={data.accounts}
          canManage={canManage}
        />
        <ContributionLog
          accounts={data.accounts}
          recentContributions={data.recentContributions}
          currentMonthlyContribution={data.currentMonthlyContribution}
          limitsUseYtdOverride={data.people.some((p) => p.limits.usesYtdOverride)}
          taxYear={data.currentTaxYear}
          canManage={canManage}
        />
      </div>
    </div>
  );
}
