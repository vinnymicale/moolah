"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Wand2, Plus, Loader2, Play, Pencil, Eye, X, ChevronUp, ChevronDown, GripVertical, Undo2 } from "lucide-react";
import { deleteRuleAction, setRuleEnabledAction, reorderRulesAction } from "@/actions/rules";
import {
  previewRulesAction,
  applyRulesAction,
  undoRuleRunAction,
  type RulePreview,
  type PreviewSample,
  type ApplyResult,
} from "@/actions/rule-runs";
import type { CategoryDTO, AccountDTO, RuleDTO, TagDTO } from "@/lib/queries";
import { conditionLabel, actionLabel, type RuleCondition, type RuleAction } from "@/lib/rules";
import { moveInArray, reconcileOrder } from "@/lib/collections";
import { formatUSD } from "@/lib/money";
import { RuleEditor } from "./RuleEditor";
import ConfirmDeleteButton from "@/components/ConfirmDeleteButton";

type Props = { rules: RuleDTO[]; categories: CategoryDTO[]; accounts: AccountDTO[]; tags: TagDTO[] };

/** Human summary of a dry run, shared by the header button and the per-row one. */
function previewSummary(res: RulePreview, scope: string): string {
  const parts: string[] = [];
  if (res.wouldCategorize) parts.push(`categorize ${res.wouldCategorize}`);
  if (res.wouldRename) parts.push(`rename ${res.wouldRename}`);
  if (res.wouldMarkTransfer) parts.push(`mark ${res.wouldMarkTransfer} transfer${res.wouldMarkTransfer === 1 ? "" : "s"}`);
  if (res.wouldSplit) parts.push(`split ${res.wouldSplit}`);
  if (res.wouldTag) parts.push(`tag ${res.wouldTag}`);
  if (parts.length === 0) return `No transactions in the last year would change (${scope}).`;
  return `${scope}: would ${parts.join(", ")} (last 365 days). Nothing changed yet.`;
}

/**
 * The dry run's sample rows, each field shown as current value → what the rule
 * would make it. Counts alone don't tell the user whether a rule is matching
 * the rows they meant, so the before side is the point of this table.
 */
function PreviewTable({ samples, more, onClose }: { samples: PreviewSample[]; more: number; onClose: () => void }) {
  return (
    <div className="mb-3 overflow-hidden rounded-lg border border-line">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="text-xs font-medium text-muted">
          {samples.length === 1 ? "1 example row" : `${samples.length} example rows`}
          {more > 0 && ` (${more} more would change)`}
        </span>
        <button onClick={onClose} className="text-muted hover:text-text" title="Hide preview">
          <X size={14} />
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-muted">
            <tr className="border-b border-line">
              <th className="px-3 py-2 font-medium">Transaction</th>
              <th className="px-3 py-2 font-medium">Field</th>
              <th className="px-3 py-2 font-medium">Now</th>
              <th className="px-3 py-2 font-medium">After</th>
            </tr>
          </thead>
          <tbody>
            {samples.map((sample, i) =>
              sample.changes.map((change, j) => (
                <tr key={`${i}-${j}`} className="border-b border-line last:border-0">
                  {j === 0 && (
                    <td rowSpan={sample.changes.length} className="max-w-[16rem] px-3 py-2 align-top">
                      <div className="truncate font-medium">{sample.description}</div>
                      <div className="text-muted">
                        {sample.date} · {formatUSD(sample.amount)}
                      </div>
                    </td>
                  )}
                  <td className="px-3 py-2 align-top text-muted">{change.field}</td>
                  <td className="max-w-[12rem] px-3 py-2 align-top">
                    {change.before ? (
                      <span className="line-through decoration-muted">{change.before}</span>
                    ) : (
                      <span className="text-muted">empty</span>
                    )}
                  </td>
                  <td className="max-w-[12rem] px-3 py-2 align-top font-medium">{change.after}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Human summary of a real run. */
function applySummary(res: ApplyResult, scope: string): string {
  const parts: string[] = [];
  if (res.categorized) parts.push(`categorized ${res.categorized}`);
  if (res.renamed) parts.push(`renamed ${res.renamed}`);
  if (res.transfersMarked) parts.push(`marked ${res.transfersMarked} transfer${res.transfersMarked === 1 ? "" : "s"}`);
  if (res.split) parts.push(`split ${res.split}`);
  if (res.tagged) parts.push(`tagged ${res.tagged}`);
  if (parts.length === 0) return `No transactions matched (${scope}).`;
  return `${scope}: ${parts.join(", ")}.`;
}

export function RulesCard({ rules, categories, accounts, tags }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Sample rows from the last dry run, shown as a before/after table.
  const [preview, setPreview] = useState<RulePreview | null>(null);
  // The run behind the current notice, so it can be rolled back in one click.
  const [undoableRun, setUndoableRun] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [pending, start] = useTransition();

  // Rules run top to bottom, so their order is their priority. Keep a local
  // copy so a drag or arrow click moves the row before the save comes back.
  const [order, setOrder] = useState<string[]>(() => rules.map((r) => r.id));
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  // Deleted ids stay here until the server list stops sending them back. The
  // router's cache for this entry doesn't always re-render on refresh(), so the
  // row would otherwise sit there until a reload.
  const [removed, setRemoved] = useState<string[]>([]);

  const ruleIds = rules.map((r) => r.id).join();
  useEffect(() => {
    // Reconciling the local order and the deleted-id list against the server's
    // rules can't be done during render: both depend on the previous local
    // state, not just props.
    const ids = ruleIds ? ruleIds.split(",") : [];
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOrder((prev) => reconcileOrder(prev, ids));
    setRemoved((prev) => prev.filter((id) => ids.includes(id)));
  }, [ruleIds]);

  const byId = new Map(rules.map((r) => [r.id, r]));
  const ordered = order.flatMap((id) => {
    const rule = removed.includes(id) ? undefined : byId.get(id);
    return rule ? [rule] : [];
  });

  const commitOrder = (next: string[]) => {
    const previous = order;
    setOrder(next);
    start(async () => {
      setError(null);
      const res = await reorderRulesAction(next);
      if (!res.ok) {
        setOrder(previous);
        setError(res.error);
        router.refresh();
        return;
      }
      router.refresh();
    });
  };

  // Reordering is always computed against `ordered`'s ids, not raw `order`, so
  // the client can never submit an id it isn't actually rendering a row for.
  const move = (id: string, delta: -1 | 1) => {
    const ids = ordered.map((r) => r.id);
    const from = ids.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    commitOrder(moveInArray(ids, from, to));
  };

  const handleDrop = (targetId: string) => {
    const sourceId = dragId;
    setDragId(null);
    setOverId(null);
    if (!sourceId || sourceId === targetId) return;
    const ids = ordered.map((r) => r.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    commitOrder(moveInArray(ids, from, to));
  };

  const canReorder = ordered.length > 1;

  const setEnabled = (id: string, enabled: boolean) =>
    start(async () => {
      setError(null);
      const res = await setRuleEnabledAction(id, enabled);
      if (!res.ok) return setError(res.error);
      router.refresh();
    });

  const remove = (id: string) =>
    start(async () => {
      setError(null);
      const res = await deleteRuleAction(id);
      if (!res.ok) return setError(res.error);
      setRemoved((prev) => (prev.includes(id) ? prev : [...prev, id]));
      router.refresh();
    });

  // `ruleId` scopes both runs to a single row; omitted, they cover every rule.
  const runPreview = (ruleId?: string, scope = "All rules") =>
    start(async () => {
      setError(null);
      setNotice(null);
      setPreview(null);
      setUndoableRun(null);
      const res = await previewRulesAction(ruleId);
      if (!res.ok) return setError(res.error);
      setNotice(previewSummary(res, scope));
      if (res.samples.length > 0) setPreview(res);
    });

  const applyNow = (ruleId?: string, scope = "All rules") =>
    start(async () => {
      setError(null);
      setNotice(null);
      setPreview(null);
      setUndoableRun(null);
      const res = await applyRulesAction(ruleId);
      if (!res.ok) return setError(res.error);
      setNotice(applySummary(res, scope));
      setUndoableRun(res.runId ?? null);
      router.refresh();
    });

  const undoRun = (runId: string) =>
    start(async () => {
      setError(null);
      const res = await undoRuleRunAction(runId);
      if (!res.ok) return setError(res.error);
      setNotice("Undone. Those transactions are back to how they were.");
      setUndoableRun(null);
      router.refresh();
    });

  return (
    <div className="card mt-6 overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <Wand2 size={18} className="text-brand" /> Rules &amp; automation
        </h2>
        <div className="flex items-center gap-2">
          {rules.length > 0 && (
            <>
              <button onClick={() => runPreview()} disabled={pending} className="btn-ghost h-8 text-xs" title="Dry run - see what would change without writing anything">
                {pending ? <Loader2 size={14} className="animate-spin" /> : <Eye size={14} />}
                Preview
              </button>
              <button onClick={() => applyNow()} disabled={pending} className="btn-ghost h-8 text-xs" title="Run all enabled rules over the last year of transactions">
                {pending ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
                Apply to existing
              </button>
            </>
          )}
          {editing !== "new" && (
            <button onClick={() => setEditing("new")} disabled={pending} className="btn-primary h-8 text-xs">
              <Plus size={14} /> New rule
            </button>
          )}
        </div>
      </div>

      <div className="px-4 py-4">
        <p className="mb-3 text-xs text-muted">
          When every condition of a rule holds, its actions run automatically on bank sync, CSV import, and
          via &quot;Apply to existing&quot;. Rules run top to bottom and never overwrite a category you set by hand.
          Drag a rule or use the arrows to change which one takes priority. The preview and play icons on a
          row run just that rule.
        </p>

        {error && <p className="mb-2 text-sm text-expense">{error}</p>}
        {notice && (
          <p className="mb-2 flex items-center gap-2 text-sm text-income">
            <span>{notice}</span>
            {undoableRun && (
              <button
                onClick={() => undoRun(undoableRun)}
                disabled={pending}
                className="btn-ghost h-6 text-xs"
                title="Put every transaction this run changed back the way it was"
              >
                <Undo2 size={12} /> Undo
              </button>
            )}
          </p>
        )}
        {preview && (
          <PreviewTable samples={preview.samples} more={preview.moreSamples} onClose={() => setPreview(null)} />
        )}

        {editing === "new" && (
          <RuleEditor
            categories={categories}
            accounts={accounts}
            tags={tags}
            onCancel={() => setEditing(null)}
            onError={setError}
            onSaved={() => {
              setEditing(null);
              router.refresh();
            }}
          />
        )}

        {rules.length === 0 && editing !== "new" ? (
          <p className="py-2 text-center text-sm text-muted">No rules yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {ordered.map((rule, index) =>
              editing === rule.id ? (
                <li key={rule.id} className="py-3">
                  <RuleEditor
                    rule={rule}
                    categories={categories}
                    accounts={accounts}
                    tags={tags}
                    onCancel={() => setEditing(null)}
                    onError={setError}
                    onSaved={() => {
                      setEditing(null);
                      router.refresh();
                    }}
                  />
                </li>
              ) : (
                <li
                  key={rule.id}
                  onDragOver={(e) => {
                    if (!canReorder || !dragId || pending) return;
                    e.preventDefault();
                    const over = dragId === rule.id ? null : rule.id;
                    if (overId !== over) setOverId(over);
                  }}
                  onDrop={(e) => {
                    if (!canReorder || pending) return;
                    e.preventDefault();
                    handleDrop(rule.id);
                  }}
                  className={`flex items-center gap-2 py-2.5 ${
                    overId === rule.id ? "rounded-lg ring-2 ring-brand/50" : ""
                  } ${dragId === rule.id ? "opacity-50" : ""}`}
                >
                  {canReorder && (
                    <span
                      draggable={!pending}
                      onDragStart={(e) => {
                        if (pending) return;
                        setDragId(rule.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setOverId(null);
                      }}
                      title="Drag to reorder"
                      className={`shrink-0 text-muted ${
                        pending ? "cursor-not-allowed opacity-30" : "cursor-grab active:cursor-grabbing"
                      }`}
                    >
                      <GripVertical size={14} />
                    </span>
                  )}
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    disabled={pending}
                    onChange={(e) => setEnabled(rule.id, e.target.checked)}
                    title={rule.enabled ? "Enabled" : "Disabled"}
                    className="h-4 w-4 shrink-0"
                  />
                  <div className={`min-w-0 flex-1 ${rule.enabled ? "" : "opacity-50"}`}>
                    {rule.name && <div className="text-sm font-medium">{rule.name}</div>}
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
                      <span>If </span>
                      {rule.conditions.map((c, i) => (
                        <span key={i}>
                          {i > 0 && <span className="text-muted/60">and </span>}
                          <code className="rounded bg-surface2 px-1 py-0.5">{conditionLabel(c, accounts)}</code>{" "}
                        </span>
                      ))}
                      {rule.actions.map((a, i) => (
                        <span key={i} className="text-default">
                          {actionLabel(a, categories, tags)}
                          {i < rule.actions.length - 1 ? "," : ""}{" "}
                        </span>
                      ))}
                    </div>
                  </div>
                  {canReorder && (
                    <>
                      <button
                        onClick={() => move(rule.id, -1)}
                        disabled={pending || index === 0}
                        className="btn-ghost h-7 w-7 p-0! text-muted hover:text-brand disabled:opacity-30"
                        title="Move up"
                        aria-label="Move rule up"
                      >
                        <ChevronUp size={14} />
                      </button>
                      <button
                        onClick={() => move(rule.id, 1)}
                        disabled={pending || index === ordered.length - 1}
                        className="btn-ghost h-7 w-7 p-0! text-muted hover:text-brand disabled:opacity-30"
                        title="Move down"
                        aria-label="Move rule down"
                      >
                        <ChevronDown size={14} />
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => runPreview(rule.id, rule.name || "This rule")}
                    disabled={pending}
                    className="btn-ghost h-7 w-7 p-0! text-muted hover:text-brand"
                    title="Preview just this rule"
                    aria-label="Preview this rule"
                  >
                    <Eye size={13} />
                  </button>
                  <button
                    onClick={() => applyNow(rule.id, rule.name || "This rule")}
                    disabled={pending}
                    className="btn-ghost h-7 w-7 p-0! text-muted hover:text-brand"
                    title="Apply just this rule to existing transactions"
                    aria-label="Apply this rule to existing transactions"
                  >
                    <Play size={13} />
                  </button>
                  <button
                    onClick={() => setEditing(rule.id)}
                    disabled={pending}
                    className="btn-ghost h-7 w-7 p-0! text-muted hover:text-brand"
                    title="Edit rule"
                  >
                    <Pencil size={13} />
                  </button>
                  <ConfirmDeleteButton
                    onConfirm={() => remove(rule.id)}
                    label={rule.name || "this rule"}
                    title="Delete rule"
                    disabled={pending}
                    size="sm"
                  />
                </li>
              ),
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
