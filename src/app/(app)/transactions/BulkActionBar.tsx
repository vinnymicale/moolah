"use client";

import { useState, useTransition } from "react";
import { ArrowLeftRight, CheckCircle2, Clock, Trash2, X } from "lucide-react";
import {
  bulkAddTagAction, bulkDeleteTransactionsAction, bulkRemoveTagAction, bulkSetAccountAction,
  bulkSetCategoryAction, bulkSetClearedAction, pairTransfersAction, unpairTransferAction,
} from "@/actions/transactions";
import { NewTagModal } from "@/components/NewTagModal";
import type { AccountDTO, CategoryDTO, TagDTO, TransactionDTO } from "@/lib/queries";
import { useConfirmAction } from "@/lib/useConfirmAction";

/** What can be done to every selected transaction at once. */
export function BulkActionBar({
  selected,
  allMatching,
  items,
  accounts,
  categories,
  tags,
  onDone,
  onError,
}: {
  selected: Set<string>;
  /** The selection covers every match, not just the loaded page. */
  allMatching: boolean;
  items: TransactionDTO[];
  accounts: AccountDTO[];
  categories: CategoryDTO[];
  tags: TagDTO[];
  onDone: () => void;
  onError: (message: string | null) => void;
}) {
  const [pending, start] = useTransition();
  const [namingTag, setNamingTag] = useState(false);

  const runBulk = (fn: (ids: string[]) => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      onError(null);
      const ids = [...selected];
      if (ids.length === 0) return;
      const res = await fn(ids);
      if (res.ok) onDone();
      else onError(res.error ?? "Something went wrong.");
    });

  const { armed: deleteArmed, trigger: bulkDelete } = useConfirmAction(() =>
    runBulk((ids) => bulkDeleteTransactionsAction(ids)),
  );

  return (
    <>
      <div className="sticky top-[61px] z-20 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-brand/40 bg-[color-mix(in_srgb,var(--brand)_5%,var(--surface))] px-3 py-2 shadow-rest md:top-0">
        <span className="text-sm font-medium">
          {selected.size} selected{allMatching ? " (all matches)" : ""}
        </span>

        <select
          className="input h-8 w-auto text-xs"
          value=""
          disabled={pending}
          onChange={(e) => { const v = e.target.value; e.currentTarget.value = ""; runBulk((ids) => bulkSetCategoryAction(ids, v === "__none__" ? null : v)); }}
        >
          <option value="" disabled>Set category…</option>
          <option value="__none__">Uncategorized</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>

        <select
          className="input h-8 w-auto text-xs"
          value=""
          disabled={pending}
          onChange={(e) => { const v = e.target.value; e.currentTarget.value = ""; runBulk((ids) => bulkSetAccountAction(ids, v === "__none__" ? null : v)); }}
        >
          <option value="" disabled>Set account…</option>
          <option value="__none__">No account</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>

        <select
          className="input h-8 w-auto text-xs"
          defaultValue=""
          disabled={pending}
          onChange={(e) => {
            const v = e.currentTarget.value;
            e.currentTarget.value = "";
            if (!v) return;
            if (v === "__create__") {
              setNamingTag(true);
              return;
            }
            runBulk((ids) => bulkAddTagAction(ids, v));
          }}
        >
          <option value="" disabled>
            Add tag…
          </option>
          <option value="__create__">＋ New tag…</option>
          {tags.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        {tags.length > 0 && (
          <select
            className="input h-8 w-auto text-xs"
            defaultValue=""
            disabled={pending}
            onChange={(e) => {
              const v = e.currentTarget.value;
              e.currentTarget.value = "";
              if (v) runBulk((ids) => bulkRemoveTagAction(ids, v));
            }}
          >
            <option value="" disabled>
              Remove tag…
            </option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}

        <button onClick={() => runBulk((ids) => bulkSetClearedAction(ids, true))} disabled={pending} className="btn-ghost h-8 text-xs" title="Mark as cleared">
          <CheckCircle2 size={14} /> Cleared
        </button>
        <button onClick={() => runBulk((ids) => bulkSetClearedAction(ids, false))} disabled={pending} className="btn-ghost h-8 text-xs" title="Mark as expected/pending">
          <Clock size={14} /> Expected
        </button>
        {selected.size === 2 && (
          <button
            onClick={() => { const [a, b] = [...selected]; runBulk(() => pairTransfersAction(a, b)); }}
            disabled={pending}
            className="btn-ghost h-8 text-xs"
            title="Link these two as the two sides of a transfer (excluded from totals)"
          >
            <ArrowLeftRight size={14} /> Link as transfer
          </button>
        )}
        {selected.size === 1 && items.find((t) => selected.has(t.id))?.isTransfer && (
          <button
            onClick={() => { const [id] = [...selected]; runBulk(() => unpairTransferAction(id)); }}
            disabled={pending}
            className="btn-ghost h-8 text-xs"
            title="Unlink this transfer pair"
          >
            <ArrowLeftRight size={14} /> Unlink transfer
          </button>
        )}
        <button onClick={bulkDelete} disabled={pending} className="btn-danger h-8 text-xs" title="Moves to Recently deleted, where it can be restored">
          <Trash2 size={14} /> {deleteArmed ? `Move ${selected.size} to trash?` : "Delete"}
        </button>
        <button onClick={onDone} className="btn-ghost ml-auto h-8 w-8 p-0!" title="Clear selection">
          <X size={15} />
        </button>
      </div>
      {namingTag && (
          <NewTagModal
            onClose={() => setNamingTag(false)}
            onCreated={(tag) => {
              setNamingTag(false);
              runBulk((ids) => bulkAddTagAction(ids, tag.id));
            }}
          />
        )}
    </>
  );
}
