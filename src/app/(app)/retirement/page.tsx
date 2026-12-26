import Link from "next/link";
import { requirePageCapability } from "@/lib/household";
import { getRetirementPageData } from "@/lib/queries/retirement";
import { getRetirementPlanView } from "@/lib/queries/retirement-plan";
import { getDemoViewer } from "@/lib/demo-session";
import { userTodayISO } from "@/lib/user-tz";
import { PageHeader, EmptyState } from "@/components/ui-bits";
import { SetupWizard } from "./SetupWizard";
import { ReviewCard } from "./ReviewCard";
import { PlanTab } from "./PlanTab";
import { DetailsTab } from "./DetailsTab";

const DEMO_MODE = process.env.DEMO_MODE === "true";

async function pageViewer() {
  if (DEMO_MODE) {
    const viewer = await getDemoViewer();
    return {
      householdId: viewer?.householdId ?? "",
      viewerId: viewer?.userId ?? null,
      canManage: true,
      canViewAccounts: true,
      canViewTransactions: true,
    };
  }
  const { householdId, userId, can } = await requirePageCapability("VIEW_RETIREMENT");
  return {
    householdId,
    viewerId: userId,
    canManage: can("MANAGE_RETIREMENT"),
    canViewAccounts: can("VIEW_ACCOUNTS"),
    canViewTransactions: can("VIEW_TRANSACTIONS"),
  };
}

export default async function RetirementPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; year?: string }>;
}) {
  const { householdId, viewerId, ...access } = await pageViewer();
  const { canManage } = access;
  const today = await userTodayISO();
  const { tab, year } = await searchParams;
  const yearParam = Number(year);
  // Only Details shows these, so the Plan tab doesn't wait for them.
  const [view, data] = await Promise.all([
    getRetirementPlanView({ householdId, todayISO: today, viewerId, ...access }),
    tab === "details"
      ? getRetirementPageData(householdId, today, Number.isInteger(yearParam) ? yearParam : undefined)
      : null,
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
    const { employerMatches } = data ?? (await getRetirementPageData(householdId, today));
    return (
      <SetupWizard
        view={view}
        viewerId={viewerId}
        matchedAccountIds={employerMatches.map((m) => m.financialAccountId)}
        todayISO={today}
      />
    );
  }

  // The saved matches cover left-out accounts too, which this viewer may not have been sent.
  const sentIds = new Set(view.accounts.map((a) => a.id));
  const details = data && {
    ...data,
    employerMatches: data.employerMatches.filter((m) => sentIds.has(m.financialAccountId)),
  };

  return (
    // The scenario panel is fixed, so the page leaves space for it: beside it on desktop, below on a phone.
    <div className="stagger page-shell max-lg:has-data-scenario-panel:pb-[55vh] lg:has-data-scenario-panel:pr-96">
      <PageHeader title="Retirement" subtitle="Plan for the long game." />

      <div className="mb-5 flex w-fit gap-1 rounded-lg border border-line bg-surface2 p-1 text-sm">
        <Link
          href="/retirement"
          aria-current={!data ? "page" : undefined}
          className={`rounded-md px-3 py-1 ${!data ? "bg-surface font-medium" : "text-muted"}`}
        >
          Plan
        </Link>
        <Link
          href="/retirement?tab=details"
          aria-current={data ? "page" : undefined}
          className={`rounded-md px-3 py-1 ${data ? "bg-surface font-medium" : "text-muted"}`}
        >
          Details
        </Link>
      </div>

      {view.needsReview && <ReviewCard view={view} canManage={canManage} />}

      {details ? (
        <DetailsTab
          view={view}
          settings={settings}
          thisYear={input.startYear}
          todayISO={today}
          data={details}
          canManage={canManage}
        />
      ) : (
        <PlanTab view={view} canManage={canManage} />
      )}
    </div>
  );
}
