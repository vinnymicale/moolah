import { requirePageCapability } from "@/lib/household";
import { getAccounts } from "@/lib/queries/accounts";
import { getReconciliation, type ReconcileViewDTO } from "@/lib/queries/reconcile";
import { userTodayISO } from "@/lib/user-tz";
import { DEMO_ACCOUNTS, DEMO_TRANSACTIONS } from "@/lib/demo-data";
import { EmptyState, PageHeader } from "@/components/ui-bits";
import { AccountsTabs } from "../AccountsTabs";
import { AccountPicker } from "./AccountPicker";
import { ReconcilePanel } from "./ReconcilePanel";

const DEMO_MODE = process.env.DEMO_MODE === "true";

function demoView(accountId: string): ReconcileViewDTO {
  return {
    accountId,
    isAsset: DEMO_ACCOUNTS.find((a) => a.id === accountId)?.isAsset ?? true,
    previous: null,
    open: DEMO_TRANSACTIONS.filter((t) => t.accountId === accountId && t.cleared).sort((a, b) =>
      a.date.localeCompare(b.date),
    ),
    history: [],
  };
}

export default async function ReconcilePage({ searchParams }: { searchParams: Promise<{ account?: string }> }) {
  const { account: wanted } = await searchParams;
  let householdId = "";
  let canEdit = true;
  if (!DEMO_MODE) {
    await requirePageCapability("VIEW_ACCOUNTS");
    const ctx = await requirePageCapability("VIEW_TRANSACTIONS");
    householdId = ctx.householdId;
    canEdit = ctx.can("EDIT_TRANSACTIONS");
  }
  const accounts = (DEMO_MODE ? DEMO_ACCOUNTS : await getAccounts(householdId)).filter((a) => !a.archived);
  const account = accounts.find((a) => a.id === wanted) ?? accounts[0];
  const view = account && (DEMO_MODE ? demoView(account.id) : await getReconciliation(householdId, account.id));

  return (
    <div className="page-shell">
      <PageHeader title="Accounts" subtitle="Check an account against your bank statement, line by line." />
      <AccountsTabs active="reconcile" />
      {view ? (
        <>
          <AccountPicker accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} selectedId={account.id} />
          <ReconcilePanel
            // Start over for another account, or once a statement is done or undone.
            key={`${account.id}:${view.previous?.statementDate ?? ""}`}
            view={view}
            today={await userTodayISO()}
            canEdit={canEdit}
          />
        </>
      ) : (
        <EmptyState
          title="No accounts yet"
          description="Add an account and you can check it against its statements here."
          cta={{ href: "/accounts", label: "Go to accounts" }}
        />
      )}
    </div>
  );
}
