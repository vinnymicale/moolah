import type { Ref } from "react";
import { ArrowLeftRight, BadgeCheck, Clock, Paperclip, Pencil, StickyNote } from "lucide-react";
import { Amount } from "@/components/Amount";
import { TxnAvatar } from "@/components/TxnAvatar";
import { formatMonthDayYear } from "@/lib/dates";
import { isRefund } from "@/lib/refunds";
import type { AccountDTO, CategoryDTO, TransactionDTO } from "@/lib/queries";

// Shared by the header and the rows so the wide layout's columns line up.
export const CATEGORY_COLUMN = "w-36 shrink-0 @6xl:w-52";
export const ACCOUNT_COLUMN = "w-40 shrink-0 @6xl:w-60";
export const DATE_COLUMN = "w-28 shrink-0";
export const AMOUNT_COLUMN = "@4xl:w-32";

export function TransactionRow({
  txn: t,
  category: cat,
  account: acct,
  selected,
  focused,
  rowRef,
  onSelect,
  onOpen,
}: {
  txn: TransactionDTO;
  category?: CategoryDTO;
  account?: AccountDTO;
  selected: boolean;
  /** Arrived here from global search; highlighted for a moment. */
  focused: boolean;
  rowRef?: Ref<HTMLDivElement>;
  onSelect: (shiftKey: boolean) => void;
  onOpen: () => void;
}) {
  return (
    <div
      ref={rowRef}
      className={`group flex items-center gap-2 px-2 transition-colors sm:px-3 ${
        focused ? "bg-brand/15 ring-2 ring-inset ring-brand/40" : selected ? "bg-brand/5" : "hover:bg-surface2/60"
      }`}
    >
      <label className="flex h-full cursor-pointer items-center px-2 py-3" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          checked={selected}
          onClick={(e) => onSelect(e.shiftKey)}
          onChange={() => {}}
          aria-label={`Select ${t.description}`}
        />
      </label>
      <button
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pr-2 text-left"
      >
        <TxnAvatar logoUrl={t.merchantLogoUrl} cat={cat} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {t.description}
            {t.note && (
              <StickyNote size={12} className="ml-1.5 inline align-middle text-muted" aria-label="Has a note" />
            )}
            {t.attachments.length > 0 && (
              <Paperclip size={12} className="ml-1.5 inline align-middle text-muted" aria-label="Has attachments" />
            )}
            {t.reconciled && (
              <BadgeCheck size={13} className="ml-1.5 inline align-middle text-muted" aria-label="Matched to a statement" />
            )}
            {!t.cleared && (
              <span className="ml-2 inline-flex items-center gap-1 align-middle text-[11px] text-warning">
                <Clock size={11} /> {t.plaidTransactionId ? "pending" : "expected"}
              </span>
            )}
            {isRefund(t) && <span className="ml-2 align-middle text-[11px] text-muted">refund</span>}
            {t.isTransfer && (
              <span className="ml-2 inline-flex items-center gap-1 align-middle text-[11px] text-muted" title="Transfer pair - excluded from totals">
                <ArrowLeftRight size={11} /> transfer
              </span>
            )}
            {t.tags.map((tag) => (
              <span
                key={tag.id}
                className="ml-1 inline-flex items-center gap-1 rounded-full border border-line px-1.5 py-px align-middle text-[10px] font-normal text-muted"
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tag.color }} />
                {tag.name}
              </span>
            ))}
          </p>
          <p className="truncate text-xs text-muted">
            <span className="@4xl:hidden">
              {formatMonthDayYear(t.date)}
              {cat ? ` · ${cat.name}` : ""}
              {acct ? ` · ${acct.name}` : ""}
              {t.note ? " · " : ""}
            </span>
            {t.note}
          </p>
        </div>
        <span className={`hidden truncate text-sm text-muted @4xl:block ${CATEGORY_COLUMN}`}>{cat?.name ?? "Uncategorized"}</span>
        <span className={`hidden truncate text-sm text-muted @4xl:block ${ACCOUNT_COLUMN}`}>{acct?.name ?? "-"}</span>
        <span className={`hidden text-sm text-muted @4xl:block ${DATE_COLUMN}`}>{formatMonthDayYear(t.date)}</span>
        <Amount type={t.type} amount={t.amount} isTransfer={t.isTransfer} className={`shrink-0 text-right font-semibold ${AMOUNT_COLUMN}`} />
        <Pencil
          size={13}
          className="hidden shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100 sm:block"
          aria-hidden="true"
        />
      </button>
    </div>
  );
}
