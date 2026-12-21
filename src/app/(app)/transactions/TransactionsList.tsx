"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookmarkPlus, CheckSquare, ChevronLeft, ChevronRight, Copy, Download, Paperclip, Plus, Search, Square, Trash } from "lucide-react";
import { Amount } from "@/components/Amount";
import { TransactionModal } from "@/components/TransactionModal";
import { TrashDrawer } from "./TrashDrawer";
import { BulkActionBar } from "./BulkActionBar";
import { DedupModal } from "./DedupModal";
import { ACCOUNT_COLUMN, AMOUNT_COLUMN, CATEGORY_COLUMN, DATE_COLUMN, TransactionRow } from "./TransactionRow";
import { FilterSidebar, type FilterGroup } from "./FilterSidebar";
import { formatUSD } from "@/lib/money";
import { monthLabel } from "@/lib/dates";
import { Modal } from "@/components/Modal";
import { matchingTransactionIdsAction } from "@/actions/transactions";
import type { AccountDTO, CategoryDTO, TagDTO, TransactionDTO, TransactionsPageDTO } from "@/lib/queries";
import { toggleInSet } from "@/lib/collections";
import { ManageFilters } from "./ManageFilters";
import { endOfMonthDay, toSet, type StatusOpt, type TxnTypeOpt } from "./transactions-utils";
import { useSavedFilters } from "./useSavedFilters";
import type { SavedFilter } from "@/lib/saved-filters";


export function TransactionsList({
  txnPage,
  accounts,
  categories,
  tags,
  recurring,
  range,
  rangeLabel,
  monthISO,
  prevMonthISO,
  nextMonthISO,
  initialSearch = "",
  initialTypes = "",
  initialStatuses = "",
  initialAccountId = "",
  initialCategoryId = "",
  initialTagId = "",
  initialRecurringId = "",
  initialAmountMin = "",
  initialAmountMax = "",
  focusId = "",
  customFrom = "",
  customTo = "",
  canExport = false,
  savedFilters: filtersOnAccount = null,
}: {
  txnPage: TransactionsPageDTO;
  accounts: AccountDTO[];
  categories: CategoryDTO[];
  tags: TagDTO[];
  /** Recurring rules, for the "Recurring" filter group. */
  recurring: { id: string; description: string }[];
  range: string;
  rangeLabel: string;
  monthISO: string;
  prevMonthISO: string;
  nextMonthISO: string;
  initialSearch?: string;
  initialTypes?: string;
  initialStatuses?: string;
  initialAccountId?: string;
  initialCategoryId?: string;
  initialTagId?: string;
  initialRecurringId?: string;
  initialAmountMin?: string;
  initialAmountMax?: string;
  focusId?: string;
  customFrom?: string;
  customTo?: string;
  canExport?: boolean;
  /** Null in the demo, which keeps them in the browser. */
  savedFilters?: SavedFilter[] | null;
}) {
  const router = useRouter();
  const focusRef = useRef<HTMLDivElement>(null);
  // Briefly highlight a transaction navigated to from global search: scroll it
  // into view and fade the highlight out after a moment. Initialised from the
  // prop so no synchronous state set is needed on mount.
  const [highlightId, setHighlightId] = useState(focusId);

  useEffect(() => {
    if (!focusId) return;
    focusRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    const t = setTimeout(() => setHighlightId(""), 2600);
    return () => clearTimeout(t);
  }, [focusId]);

  // Filters live in the URL so the server can filter and page the query; the
  // FilterSidebar renders straight from the props and every change navigates.
  // Only the search box keeps local state, debounced into router.replace.
  const typeFilter = useMemo(() => toSet(initialTypes), [initialTypes]);
  const statusFilter = useMemo(() => toSet(initialStatuses), [initialStatuses]);
  const catFilter = useMemo(() => toSet(initialCategoryId), [initialCategoryId]);
  const acctFilter = useMemo(() => toSet(initialAccountId), [initialAccountId]);
  const tagFilter = useMemo(() => toSet(initialTagId), [initialTagId]);
  const recurringFilter = useMemo(() => toSet(initialRecurringId), [initialRecurringId]);
  const [search, setSearch] = useState(initialSearch);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // Keep the box in step with the URL (back button, saved filters) but never
  // clobber text the user is actively typing.
  useEffect(() => {
    if (document.activeElement === searchInputRef.current) return;
    setSearch(initialSearch);
  }, [initialSearch]);
  // The amount boxes are exact-vs-range alternatives over the same amin/amax
  // params: an exact value pins both bounds, so filling it clears min/max and
  // vice versa. Local state debounced into the URL, like the search box.
  const exactFromUrl = initialAmountMin !== "" && initialAmountMin === initialAmountMax ? initialAmountMin : "";
  const [amtExact, setAmtExact] = useState(exactFromUrl);
  const [amtMin, setAmtMin] = useState(exactFromUrl ? "" : initialAmountMin);
  const [amtMax, setAmtMax] = useState(exactFromUrl ? "" : initialAmountMax);
  const amountBoxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (amountBoxRef.current?.contains(document.activeElement)) return;
    const ex = initialAmountMin !== "" && initialAmountMin === initialAmountMax ? initialAmountMin : "";
    setAmtExact(ex);
    setAmtMin(ex ? "" : initialAmountMin);
    setAmtMax(ex ? "" : initialAmountMax);
  }, [initialAmountMin, initialAmountMax]);

  const [editing, setEditing] = useState<TransactionDTO | null>(null);
  const [adding, setAdding] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [dedupOpen, setDedupOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Set once the selection has been escalated past the loaded page, so the
  // bar can say so and the escalation prompt can stand down.
  const [selectedAllMatching, setSelectedAllMatching] = useState(false);
  const [selectAllPending, setSelectAllPending] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);

  const items = txnPage.items;

  // Query-string helpers. currentParams reflects the URL this page was
  // rendered from; urlWith applies overrides (null/"" deletes a key) and drops
  // the page param, since any filter or range change restarts at page 1.
  const currentParams = () => {
    const p: Record<string, string> = {};
    if (range === "custom") {
      p.range = "custom";
      p.from = customFrom;
      p.to = customTo;
    } else if (range === "month") p.m = monthISO.slice(0, 7);
    else p.range = range;
    if (initialSearch) p.q = initialSearch;
    if (initialTypes) p.type = initialTypes;
    if (initialStatuses) p.status = initialStatuses;
    if (initialCategoryId) p.category = initialCategoryId;
    if (initialAccountId) p.account = initialAccountId;
    if (initialTagId) p.tag = initialTagId;
    if (initialRecurringId) p.recurring = initialRecurringId;
    if (initialAmountMin) p.amin = initialAmountMin;
    if (initialAmountMax) p.amax = initialAmountMax;
    return p;
  };
  const urlWith = (overrides: Record<string, string | null>, path = "/transactions") => {
    const p = currentParams();
    for (const [k, v] of Object.entries(overrides)) {
      if (v === null || v === "") delete p[k];
      else p[k] = v;
    }
    const qs = new URLSearchParams(p).toString();
    return qs ? `${path}?${qs}` : path;
  };

  // Debounce typed search into the URL. Skipped while the input matches the
  // URL so applying a saved filter or navigating doesn't fire a redundant
  // replace.
  useEffect(() => {
    if (search.trim() === initialSearch) return;
    const t = setTimeout(() => {
      router.replace(urlWith({ q: search.trim() }), { scroll: false });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, initialSearch]);

  // Push the amount boxes into the URL. An exact value wins over min/max,
  // which the change handlers keep mutually exclusive anyway.
  useEffect(() => {
    const ex = amtExact.trim();
    const lo = ex || amtMin.trim();
    const hi = ex || amtMax.trim();
    if (lo === initialAmountMin && hi === initialAmountMax) return;
    const t = setTimeout(() => {
      router.replace(urlWith({ amin: lo, amax: hi }), { scroll: false });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amtExact, amtMin, amtMax, initialAmountMin, initialAmountMax]);

  const setTypeFilter = (s: Set<string>) => router.push(urlWith({ type: [...s].join(",") }));
  const setStatusFilter = (s: Set<string>) => router.push(urlWith({ status: [...s].join(",") }));
  const setCatFilter = (s: Set<string>) => router.push(urlWith({ category: [...s].join(",") }));
  const setAcctFilter = (s: Set<string>) => router.push(urlWith({ account: [...s].join(",") }));
  const setTagFilter = (s: Set<string>) => router.push(urlWith({ tag: [...s].join(",") }));
  const setRecurringFilter = (s: Set<string>) => router.push(urlWith({ recurring: [...s].join(",") }));

  const filterGroups: FilterGroup[] = [
    {
      key: "type",
      label: "Type",
      selected: typeFilter,
      onChange: setTypeFilter,
      options: [
        { value: "EXPENSE", label: "Expenses" },
        { value: "INCOME", label: "Income" },
      ],
    },
    {
      key: "status",
      label: "Status",
      selected: statusFilter,
      onChange: setStatusFilter,
      options: [
        { value: "CLEARED", label: "Cleared" },
        { value: "PENDING", label: "Pending" },
      ],
    },
    {
      key: "category",
      label: "Categories",
      selected: catFilter,
      onChange: setCatFilter,
      options: [
        { value: "__uncategorized__", label: "Uncategorized" },
        ...categories.map((c) => ({ value: c.id, label: c.name, color: c.color, icon: c.icon })),
      ],
    },
    ...(accounts.length > 0
      ? [{
          key: "account",
          label: "Accounts",
          selected: acctFilter,
          onChange: setAcctFilter,
          options: [
            ...accounts.map((a) => ({ value: a.id, label: a.name, color: a.color })),
            { value: "__none__", label: "No account" },
          ],
        }]
      : []),
    ...(tags.length > 0
      ? [{
          key: "tag",
          label: "Tags",
          selected: tagFilter,
          onChange: setTagFilter,
          options: tags.map((t) => ({ value: t.id, label: t.name, color: t.color })),
        }]
      : []),
    ...(recurring.length > 0
      ? [{
          key: "recurring",
          label: "Recurring",
          selected: recurringFilter,
          onChange: setRecurringFilter,
          options: [
            ...recurring.map((r) => ({ value: r.id, label: r.description })),
            { value: "__onetime__", label: "Not recurring" },
          ],
        }]
      : []),
  ];

  const { filters: savedFilters, save: saveFilter, remove: removeFilter } = useSavedFilters(filtersOnAccount);
  const applyFilter = (f: SavedFilter) => {
    setSearch(f.search);
    router.push(urlWith({
      q: f.search.trim(),
      type: f.types.join(","),
      status: f.statuses.join(","),
      category: f.cats.join(","),
      account: f.accts.join(","),
      tag: (f.tags ?? []).join(","),
      recurring: (f.recurring ?? []).join(","),
      amin: f.amountMin ?? "",
      amax: f.amountMax ?? "",
    }));
  };
  const [namingFilter, setNamingFilter] = useState(false);
  const [filterName, setFilterName] = useState("");
  const [filterError, setFilterError] = useState<string | null>(null);
  const saveCurrentFilter = async () => {
    const name = filterName.trim();
    if (!name) return;
    const failed = await saveFilter({
      name,
      search: search.trim(),
      types: [...typeFilter] as TxnTypeOpt[],
      statuses: [...statusFilter] as StatusOpt[],
      cats: [...catFilter],
      accts: [...acctFilter],
      tags: [...tagFilter],
      recurring: [...recurringFilter],
      amountMin: initialAmountMin,
      amountMax: initialAmountMax,
    });
    setFilterError(failed);
    if (failed) return;
    setNamingFilter(false);
    setFilterName("");
  };
  const hasActiveFilters = !!search.trim() || typeFilter.size > 0 || statusFilter.size > 0 || catFilter.size > 0 || acctFilter.size > 0 || tagFilter.size > 0 || recurringFilter.size > 0 || !!initialAmountMin || !!initialAmountMax;
  const clearAllFilters = () => {
    setSearch("");
    setAmtExact("");
    setAmtMin("");
    setAmtMax("");
    router.push(urlWith({ q: null, type: null, status: null, category: null, account: null, tag: null, recurring: null, amin: null, amax: null }));
  };

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const acctById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const changeRange = (value: string) => {
    const dropRange = { m: null, range: null, from: null, to: null } as const;
    if (value === "custom") {
      // Default the custom window to the current month until the user edits it.
      const from = customFrom || `${monthISO.slice(0, 7)}-01`;
      const to = customTo || monthISO.slice(0, 7) + "-" + endOfMonthDay(monthISO);
      router.push(urlWith({ ...dropRange, range: "custom", from, to }));
    } else if (value === "month") router.push(urlWith({ ...dropRange, m: monthISO.slice(0, 7) }));
    else router.push(urlWith({ ...dropRange, range: value }));
  };
  const applyCustom = (from: string, to: string) => {
    if (!from || !to) return;
    const lo = from <= to ? from : to;
    const hi = from <= to ? to : from;
    router.push(urlWith({ m: null, range: "custom", from: lo, to: hi }));
  };

  const allSelected = items.length > 0 && items.every((t) => selected.has(t.id));
  const toggle = (id: string) => {
    setSelectedAllMatching(false);
    setSelected((prev) => toggleInSet(prev, id));
  };
  // Shift-click selects the whole span between the last-toggled row and this
  // one, matching the click target's new state (Gmail-style).
  const lastToggledId = useRef<string | null>(null);
  const selectClick = (id: string, shiftKey: boolean) => {
    const anchor = lastToggledId.current;
    lastToggledId.current = id;
    if (shiftKey && anchor && anchor !== id) {
      const ids = items.map((t) => t.id);
      const from = ids.indexOf(anchor);
      const to = ids.indexOf(id);
      if (from >= 0 && to >= 0) {
        const [lo, hi] = from < to ? [from, to] : [to, from];
        const adding = !selected.has(id);
        setSelectedAllMatching(false);
        setSelected((prev) => {
          const next = new Set(prev);
          for (const spanId of ids.slice(lo, hi + 1)) {
            if (adding) next.add(spanId);
            else next.delete(spanId);
          }
          return next;
        });
        return;
      }
    }
    toggle(id);
  };
  const toggleAll = () => {
    setSelectedAllMatching(false);
    setSelected(allSelected ? new Set() : new Set(items.map((t) => t.id)));
  };
  const clearSelection = () => {
    setSelectedAllMatching(false);
    setSelected(new Set());
  };

  // Escalate from the loaded page to every row the current range and filters
  // match. The ids are resolved server-side from the same params the page was
  // rendered with, so the selection covers rows that were never fetched.
  const selectAllMatching = async () => {
    setSelectAllPending(true);
    setBulkError(null);
    try {
      const res = await matchingTransactionIdsAction(currentParams());
      setSelected(new Set(res.ids));
      setSelectedAllMatching(true);
      if (res.truncated) {
        setBulkError(`Selected the first ${res.ids.length} of ${res.total} matches. Narrow the filters to reach the rest.`);
      }
    } catch {
      setBulkError("Couldn't select every match. Try again.");
    } finally {
      setSelectAllPending(false);
    }
  };

  // The export route re-runs the same range + filters server-side, so the CSV
  // covers every matching row, not just the loaded page.
  const exportCsv = () => {
    window.location.href = urlWith({}, "/transactions/export");
  };
  const exportAttachments = () => {
    window.location.href = urlWith({}, "/transactions/attachments");
  };

  return (
    <div>
      {/* Toolbar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="ml-auto flex gap-2">
          <button onClick={() => setDedupOpen(true)} className="btn-ghost h-9" title="Find and remove duplicate transactions">
            <Copy size={15} /> <span className="hidden xl:inline">Find duplicates</span>
          </button>
          <button onClick={() => setTrashOpen(true)} className="btn-ghost h-9" title="Recently deleted">
            <Trash size={15} /> <span className="hidden xl:inline">Recently deleted</span>
          </button>
          {canExport && (
            <>
              <button onClick={exportCsv} className="btn-ghost h-9" title="Export CSV">
                <Download size={15} /> <span className="hidden xl:inline">Export Current</span>
              </button>
              <button onClick={exportAttachments} className="btn-ghost h-9" title="Export attachments (.zip)">
                <Paperclip size={15} /> <span className="hidden xl:inline">Export Attachments</span>
              </button>
            </>
          )}
          <button onClick={() => setAdding(true)} className="btn-primary h-9">
            <Plus size={16} /> Add
          </button>
        </div>
      </div>

      {dedupOpen && (
        <DedupModal
          onClose={() => setDedupOpen(false)}
          onChanged={() => router.refresh()}
        />
      )}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <FilterSidebar
          groups={filterGroups}
          onClearAll={clearAllFilters}
          dateRange={
            <div className="space-y-1.5">
              <select className="input h-8 w-full text-xs" value={range} onChange={(e) => changeRange(e.target.value)} aria-label="Time range">
                <option value="month">By month</option>
                <option value="3m">Last 3 months</option>
                <option value="12m">Last 12 months</option>
                <option value="ytd">Year to date</option>
                <option value="all">All time</option>
                <option value="custom">Custom range…</option>
              </select>
              {range === "month" && (
                <div className="flex items-center gap-1">
                  <Link href={urlWith({ m: prevMonthISO.slice(0, 7) })} className="btn-ghost h-8 w-8 shrink-0 p-0!" aria-label="Previous month">
                    <ChevronLeft size={16} />
                  </Link>
                  <span className="flex-1 truncate text-center text-xs font-medium">
                    {monthLabel(new Date(`${monthISO}T00:00:00Z`))}
                  </span>
                  <Link href={urlWith({ m: nextMonthISO.slice(0, 7) })} className="btn-ghost h-8 w-8 shrink-0 p-0!" aria-label="Next month">
                    <ChevronRight size={16} />
                  </Link>
                </div>
              )}
              {range !== "month" && range !== "custom" && (
                <p className="px-1 text-xs text-muted">{rangeLabel}</p>
              )}
              {range === "custom" && (
                <div className="space-y-1">
                  <input
                    type="date"
                    value={customFrom}
                    max={customTo || undefined}
                    onChange={(e) => applyCustom(e.target.value, customTo)}
                    className="input h-8 w-full text-xs"
                    aria-label="From date"
                  />
                  <input
                    type="date"
                    value={customTo}
                    min={customFrom || undefined}
                    onChange={(e) => applyCustom(customFrom, e.target.value)}
                    className="input h-8 w-full text-xs"
                    aria-label="To date"
                  />
                </div>
              )}
            </div>
          }
        />

        <div className="min-w-0 flex-1">
        {/* Search + saved filters */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-48">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input ref={searchInputRef} data-search="true" className="input pl-9" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>

          <div ref={amountBoxRef} className="flex items-center gap-1">
            <input
              inputMode="decimal"
              className="input w-28"
              placeholder="Amount"
              aria-label="Exact amount"
              value={amtExact}
              onChange={(e) => {
                setAmtExact(e.target.value);
                if (e.target.value.trim()) { setAmtMin(""); setAmtMax(""); }
              }}
            />
            <input
              inputMode="decimal"
              className="input w-24"
              placeholder="Min"
              aria-label="Minimum amount"
              value={amtMin}
              onChange={(e) => {
                setAmtMin(e.target.value);
                if (e.target.value.trim()) setAmtExact("");
              }}
            />
            <input
              inputMode="decimal"
              className="input w-24"
              placeholder="Max"
              aria-label="Maximum amount"
              value={amtMax}
              onChange={(e) => {
                setAmtMax(e.target.value);
                if (e.target.value.trim()) setAmtExact("");
              }}
            />
          </div>

          {/* Saved filters */}
          {savedFilters.length > 0 && (
            <select
              className="input w-auto"
              value=""
              onChange={(e) => {
                const f = savedFilters.find((s) => s.name === e.target.value);
                if (f) applyFilter(f);
                e.currentTarget.value = "";
              }}
              aria-label="Apply a saved filter"
            >
              <option value="" disabled>★ Saved filters…</option>
              {savedFilters.map((f) => (
                <option key={f.name} value={f.name}>{f.name}</option>
              ))}
            </select>
          )}
          {/* Clearing lives in the sidebar header; this is only the save half. */}
          {hasActiveFilters && (
            <button onClick={() => setNamingFilter(true)} className="btn-ghost h-9 text-sm" title="Save this filter combination">
              <BookmarkPlus size={15} /> <span className="hidden sm:inline">Save</span>
            </button>
          )}
          {savedFilters.length > 0 && (
            <ManageFilters filters={savedFilters} onDelete={(name) => void removeFilter(name).then(setBulkError)} />
          )}
        </div>

        {/* Bulk action bar (replaces the totals row while selecting) */}
        {selected.size > 0 ? (
          <BulkActionBar
            selected={selected}
            allMatching={selectedAllMatching}
            items={items}
            accounts={accounts}
            categories={categories}
            tags={tags}
            onDone={clearSelection}
            onError={setBulkError}
          />
        ) : (
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <button onClick={toggleAll} disabled={items.length === 0} className="flex items-center gap-1.5 text-muted hover:text-text disabled:opacity-50">
              <Square size={14} /> Select
            </button>
            <span className="text-muted">{txnPage.total} transactions</span>
            <span className="text-income">+{formatUSD(txnPage.income)}</span>
            <Amount type="EXPENSE" amount={txnPage.expense} />
            <span className="font-medium">Net {formatUSD(txnPage.income - txnPage.expense)}</span>
          </div>
        )}

        {bulkError && <p className="mb-2 text-sm text-expense">{bulkError}</p>}

        {/* Select-all header (only while selecting) */}
        {selected.size > 0 && items.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-3 px-1 text-xs">
            <button onClick={toggleAll} className="flex items-center gap-1.5 text-muted hover:text-text">
              {allSelected ? <CheckSquare size={14} /> : <Square size={14} />}
              {allSelected ? "Deselect all" : `Select all ${items.length} on this page`}
            </button>
            {allSelected && !selectedAllMatching && txnPage.total > items.length && (
              <button onClick={selectAllMatching} disabled={selectAllPending} className="text-brand underline underline-offset-2 hover:no-underline disabled:opacity-50">
                {selectAllPending ? "Selecting…" : `Select all ${txnPage.total} matching these filters`}
              </button>
            )}
            {selectedAllMatching && (
              <span className="text-muted">All {selected.size} matching rows are selected.</span>
            )}
          </div>
        )}

        {/* List */}
        <div className="@container">
          <div className="card divide-y divide-line">
            {items.length > 0 && (
              <div aria-hidden="true" className="hidden items-center gap-3 py-2 pl-23 pr-10 text-xs font-medium text-muted @4xl:flex">
                <span className="flex-1">Description</span>
                <span className={CATEGORY_COLUMN}>Category</span>
                <span className={ACCOUNT_COLUMN}>Account</span>
                <span className={DATE_COLUMN}>Date</span>
                <span className={`${AMOUNT_COLUMN} text-right`}>Amount</span>
              </div>
            )}
            {items.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-muted">No transactions match.</p>
            ) : (
              items.map((t) => {
                const focused = t.id === highlightId;
                return (
                  <TransactionRow
                    key={t.id}
                    txn={t}
                    category={t.categoryId ? catById.get(t.categoryId) : undefined}
                    account={t.accountId ? acctById.get(t.accountId) : undefined}
                    selected={selected.has(t.id)}
                    focused={focused}
                    rowRef={focused ? focusRef : undefined}
                    onSelect={(shiftKey) => selectClick(t.id, shiftKey)}
                    onOpen={() => setEditing(t)}
                  />
                );
              })
            )}
          </div>
        </div>

        {/* Pagination */}
        {txnPage.pageCount > 1 && (
          <div className="mt-4 flex items-center justify-center gap-2 text-sm">
            {txnPage.page > 1 ? (
              <Link href={urlWith({ page: String(txnPage.page - 1) })} className="btn-ghost h-9" aria-label="Previous page">
                <ChevronLeft size={16} /> Prev
              </Link>
            ) : (
              <span className="btn-ghost h-9 opacity-50" aria-hidden="true"><ChevronLeft size={16} /> Prev</span>
            )}
            <span className="text-muted">Page {txnPage.page} of {txnPage.pageCount}</span>
            {txnPage.page < txnPage.pageCount ? (
              <Link href={urlWith({ page: String(txnPage.page + 1) })} className="btn-ghost h-9" aria-label="Next page">
                Next <ChevronRight size={16} />
              </Link>
            ) : (
              <span className="btn-ghost h-9 opacity-50" aria-hidden="true">Next <ChevronRight size={16} /></span>
            )}
          </div>
        )}
        </div>
      </div>

      <Modal open={namingFilter} onClose={() => setNamingFilter(false)} title="Save filter" widthClass="max-w-sm">
        <form
          onSubmit={(e) => { e.preventDefault(); void saveCurrentFilter(); }}
          className="space-y-3"
        >
          <input
            className="input"
            placeholder='e.g. "Uber this year"'
            value={filterName}
            onChange={(e) => setFilterName(e.target.value)}
            aria-label="Filter name"
          />
          <p className="text-xs text-muted">Saving with an existing name replaces that filter.</p>
          {filterError && <p role="alert" className="text-sm text-expense">{filterError}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setNamingFilter(false)} className="btn-ghost h-9">Cancel</button>
            <button type="submit" disabled={!filterName.trim()} className="btn-primary h-9">Save</button>
          </div>
        </form>
      </Modal>

      {adding && <TransactionModal open onClose={() => setAdding(false)} accounts={accounts} categories={categories} tags={tags} />}
      {editing && <TransactionModal open onClose={() => setEditing(null)} accounts={accounts} categories={categories} transaction={editing} tags={tags} />}
      <TrashDrawer open={trashOpen} onClose={() => setTrashOpen(false)} accounts={accounts} categories={categories} />
    </div>
  );
}
