import { requirePageCapability } from "@/lib/household";
import { getAccounts, getCategories, getRecurringRules, getTags, getTransactionsPage, type TransactionsPageDTO } from "@/lib/queries";
import { addUTCMonths, isoDay, parseISODay } from "@/lib/dates";
import { getSavedFilters } from "@/lib/queries/saved-filters";
import { PageHeader } from "@/components/ui-bits";
import { TransactionsList } from "./TransactionsList";
import { resolveTransactionsRange } from "./resolve-range";
import { filterTransactionDTOs, paginateTransactionDTOs, parseTransactionFilters } from "./transactions-utils";
import { DEMO_ACCOUNTS, DEMO_CATEGORIES, DEMO_RECURRING, DEMO_TAGS, DEMO_TRANSACTIONS } from "@/lib/demo-data";
import { userTodayISO } from "@/lib/user-tz";

const DEMO_MODE = process.env.DEMO_MODE === "true";

// Cache the render for an hour. In demo mode these pages serve identical
// public data to everyone, and a crawler hitting them was costing one
// invocation plus a full origin transfer per request - enough to blow the
// free tier. An hour keeps the demo's relative dates fresh. Real households
// are unaffected: requirePageCapability() reads the session, which keeps the
// render per-request so no one is served another household's data.
export const revalidate = 3600;

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    m?: string; range?: string; from?: string; to?: string;
    q?: string; type?: string; status?: string; category?: string; account?: string; tag?: string;
    recurring?: string; amin?: string; amax?: string;
    page?: string; focus?: string;
  }>;
}) {
  const params = await searchParams;
  const ctx = DEMO_MODE ? null : await requirePageCapability("VIEW_TRANSACTIONS");
  const householdId = ctx?.householdId ?? "";
  const todayISO = await userTodayISO();
  const { range, monthISO, startISO, endISO, rangeLabel } = resolveTransactionsRange(params, todayISO);
  const monthFirst = parseISODay(monthISO);

  // Archived rules are included: their past transactions still carry the link,
  // so the filter would otherwise drop options that have matching rows.
  const [accounts, categories, tags, recurring] = DEMO_MODE
    ? [DEMO_ACCOUNTS, DEMO_CATEGORIES, DEMO_TAGS, DEMO_RECURRING]
    : await Promise.all([getAccounts(householdId), getCategories(householdId), getTags(householdId), getRecurringRules(householdId, true)]);

  // Validate id filters from the URL against real rows, keeping only ids that
  // exist (plus the "uncategorized" / "no account" sentinels).
  const catIds = new Set(categories.map((c) => c.id));
  const acctIds = new Set(accounts.map((a) => a.id));
  const filters = parseTransactionFilters(params);
  filters.categoryIds = filters.categoryIds.filter((v) => v === "__uncategorized__" || catIds.has(v));
  filters.accountIds = filters.accountIds.filter((v) => v === "__none__" || acctIds.has(v));
  const tagIdSet = new Set(tags.map((t) => t.id));
  filters.tagIds = filters.tagIds.filter((v) => tagIdSet.has(v));
  const recurringIdSet = new Set(recurring.map((r) => r.id));
  filters.recurringIds = filters.recurringIds.filter((v) => v === "__onetime__" || recurringIdSet.has(v));
  const page = Math.max(1, parseInt(params.page ?? "1", 10) || 1);

  let txnPage: TransactionsPageDTO;
  if (DEMO_MODE) {
    const inRange = DEMO_TRANSACTIONS.filter((t) => t.date >= startISO && t.date <= endISO);
    const catNames = new Map(categories.map((c) => [c.id, c.name]));
    txnPage = paginateTransactionDTOs(filterTransactionDTOs(inRange, filters, catNames), page);
  } else {
    txnPage = await getTransactionsPage(householdId, startISO, endISO, filters, page);
  }

  return (
    <div className="stagger page-shell">
      <PageHeader title="Transactions" subtitle="Search, filter and export your activity." />
      <TransactionsList
        txnPage={txnPage}
        accounts={accounts}
        categories={categories}
        tags={tags}
        recurring={recurring.map((r) => ({ id: r.id, description: r.description }))}
        range={range}
        rangeLabel={rangeLabel}
        monthISO={monthISO}
        prevMonthISO={isoDay(addUTCMonths(monthFirst, -1))}
        nextMonthISO={isoDay(addUTCMonths(monthFirst, 1))}
        initialSearch={filters.search}
        initialTypes={filters.types.join(",")}
        initialStatuses={filters.statuses.join(",")}
        initialCategoryId={filters.categoryIds.join(",")}
        initialAccountId={filters.accountIds.join(",")}
        initialTagId={filters.tagIds.join(",")}
        initialRecurringId={filters.recurringIds.join(",")}
        initialAmountMin={params.amin ?? ""}
        initialAmountMax={params.amax ?? ""}
        focusId={params.focus ?? ""}
        customFrom={range === "custom" ? startISO : ""}
        savedFilters={ctx ? await getSavedFilters(ctx.userId) : null}
        canExport={ctx ? ctx.can("EXPORT_DATA") : true}
        customTo={range === "custom" ? endISO : ""}
      />
    </div>
  );
}
