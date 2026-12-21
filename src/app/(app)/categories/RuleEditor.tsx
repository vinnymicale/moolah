"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, X } from "lucide-react";
import { createRuleAction, updateRuleAction, type RuleInput } from "@/actions/rules";
import { NewTagModal } from "@/components/NewTagModal";
import type { AccountDTO, CategoryDTO, RuleDTO, TagDTO } from "@/lib/queries";
import type { RuleAction, RuleCondition } from "@/lib/rules";

const CONDITION_TYPES = ["descriptionContains", "amountRange", "account", "type"] as const;
const ACTION_TYPES = ["setCategory", "rewriteDescription", "markTransfer", "split", "addTag"] as const;

function blankCondition(type: RuleCondition["type"]): RuleCondition {
  switch (type) {
    case "descriptionContains":
      return { type, value: "" };
    case "amountRange":
      return { type };
    case "account":
      return { type, accountId: "" };
    case "type":
      return { type, txnType: "EXPENSE" };
  }
}

function blankAction(type: RuleAction["type"]): RuleAction {
  switch (type) {
    case "setCategory":
      return { type, categoryId: "" };
    case "rewriteDescription":
      return { type, to: "" };
    case "markTransfer":
      return { type };
    case "split":
      return { type, parts: [{ categoryId: "", ratio: 1 }, { categoryId: "", ratio: 1 }] };
    case "addTag":
      return { type, tagId: "" };
  }
}

const TYPE_LABELS: Record<string, string> = {
  descriptionContains: "Description contains",
  amountRange: "Amount range",
  account: "Account",
  type: "Income / expense",
  setCategory: "Set category",
  rewriteDescription: "Rename description",
  markTransfer: "Mark as transfer",
  split: "Split by ratio",
  addTag: "Add tag",
};

export function RuleEditor({
  rule,
  categories,
  accounts,
  tags,
  onCancel,
  onSaved,
  onError,
}: {
  rule?: RuleDTO;
  categories: CategoryDTO[];
  accounts: AccountDTO[];
  tags: TagDTO[];
  onCancel: () => void;
  onSaved: () => void;
  onError: (msg: string) => void;
}) {
  const [name, setName] = useState(rule?.name ?? "");
  const [conditions, setConditions] = useState<RuleCondition[]>(
    rule?.conditions.length ? rule.conditions : [blankCondition("descriptionContains")],
  );
  const [actions, setActions] = useState<RuleAction[]>(
    rule?.actions.length ? rule.actions : [blankAction("setCategory")],
  );
  const [pending, start] = useTransition();

  const updateCondition = (i: number, c: RuleCondition) =>
    setConditions((prev) => prev.map((p, j) => (j === i ? c : p)));
  const updateAction = (i: number, a: RuleAction) =>
    setActions((prev) => prev.map((p, j) => (j === i ? a : p)));

  const save = () =>
    start(async () => {
      const input: RuleInput = {
        name: name.trim() || null,
        enabled: rule?.enabled ?? true,
        conditions,
        actions: actions as RuleInput["actions"],
      };
      const res = rule ? await updateRuleAction(rule.id, input) : await createRuleAction(input);
      if (!res.ok) return onError(res.error);
      onSaved();
    });

  return (
    <div className="rounded-lg border border-line bg-surface2/40 p-3">
      <div className="mb-3 flex items-center gap-2">
        <input
          className="input h-9 flex-1 text-sm"
          placeholder="Rule name (optional)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="mb-3">
        <div className="mb-1.5 text-xs font-medium text-muted">When all of these match</div>
        <div className="space-y-2">
          {conditions.map((c, i) => (
            <ConditionRow
              key={i}
              condition={c}
              accounts={accounts}
              onChange={(next) => updateCondition(i, next)}
              onRemove={conditions.length > 1 ? () => setConditions((p) => p.filter((_, j) => j !== i)) : undefined}
            />
          ))}
        </div>
        <button
          onClick={() => setConditions((p) => [...p, blankCondition("descriptionContains")])}
          className="btn-ghost mt-2 h-7 text-xs"
        >
          <Plus size={13} /> Add condition
        </button>
      </div>

      <div className="mb-3">
        <div className="mb-1.5 text-xs font-medium text-muted">Then do</div>
        <div className="space-y-2">
          {actions.map((a, i) => (
            <ActionRow
              key={i}
              action={a}
              categories={categories}
              tags={tags}
              onChange={(next) => updateAction(i, next)}
              onRemove={actions.length > 1 ? () => setActions((p) => p.filter((_, j) => j !== i)) : undefined}
            />
          ))}
        </div>
        <button
          onClick={() => setActions((p) => [...p, blankAction("setCategory")])}
          className="btn-ghost mt-2 h-7 text-xs"
        >
          <Plus size={13} /> Add action
        </button>
      </div>

      <div className="flex justify-end gap-2">
        <button onClick={onCancel} disabled={pending} className="btn-ghost h-9 text-sm">
          Cancel
        </button>
        <button onClick={save} disabled={pending} className="btn-primary h-9 text-sm">
          {pending && <Loader2 size={14} className="animate-spin" />}
          {rule ? "Save rule" : "Create rule"}
        </button>
      </div>
    </div>
  );
}

function ConditionRow({
  condition,
  accounts,
  onChange,
  onRemove,
}: {
  condition: RuleCondition;
  accounts: AccountDTO[];
  onChange: (c: RuleCondition) => void;
  onRemove?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        className="input h-9 w-44 text-sm"
        value={condition.type}
        onChange={(e) => onChange(blankCondition(e.target.value as RuleCondition["type"]))}
      >
        {CONDITION_TYPES.map((t) => (
          <option key={t} value={t}>{TYPE_LABELS[t]}</option>
        ))}
      </select>

      {condition.type === "descriptionContains" && (
        <input
          className="input h-9 flex-1 text-sm"
          placeholder='e.g. "costco"'
          value={condition.value}
          onChange={(e) => onChange({ type: "descriptionContains", value: e.target.value })}
        />
      )}

      {condition.type === "amountRange" && (
        <div className="flex items-center gap-1.5 text-sm">
          <span className="text-muted">$</span>
          <input
            className="input h-9 w-24 text-sm"
            type="number"
            min={0}
            placeholder="min"
            value={condition.min ?? ""}
            onChange={(e) =>
              onChange({ ...condition, min: e.target.value === "" ? undefined : Number(e.target.value) })
            }
          />
          <span className="text-muted">to $</span>
          <input
            className="input h-9 w-24 text-sm"
            type="number"
            min={0}
            placeholder="max"
            value={condition.max ?? ""}
            onChange={(e) =>
              onChange({ ...condition, max: e.target.value === "" ? undefined : Number(e.target.value) })
            }
          />
        </div>
      )}

      {condition.type === "account" && (
        <select
          className="input h-9 flex-1 text-sm"
          value={condition.accountId}
          onChange={(e) => onChange({ type: "account", accountId: e.target.value })}
        >
          <option value="">Select account…</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      )}

      {condition.type === "type" && (
        <select
          className="input h-9 w-40 text-sm"
          value={condition.txnType}
          onChange={(e) => onChange({ type: "type", txnType: e.target.value as "INCOME" | "EXPENSE" })}
        >
          <option value="EXPENSE">Expense</option>
          <option value="INCOME">Income</option>
        </select>
      )}

      {onRemove && (
        <button onClick={onRemove} className="btn-ghost h-8 w-8 p-0! text-muted hover:text-expense" title="Remove condition">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

function ActionRow({
  action,
  categories,
  tags,
  onChange,
  onRemove,
}: {
  action: RuleAction;
  categories: CategoryDTO[];
  tags: TagDTO[];
  onChange: (a: RuleAction) => void;
  onRemove?: () => void;
}) {
  const router = useRouter();
  const [namingTag, setNamingTag] = useState(false);
  // Tags created inline are held here so the new <option> exists in the same render
  // that selects it. Waiting for the refreshed `tags` prop leaves the controlled
  // select with a value it has no option for, and it silently snaps back to blank.
  const [createdTags, setCreatedTags] = useState<{ id: string; name: string }[]>([]);
  const tagOptions: { id: string; name: string }[] = [
    ...tags,
    ...createdTags.filter((c) => !tags.some((t) => t.id === c.id)),
  ];
  return (
    <div className="flex flex-wrap items-start gap-2">
      <select
        className="input h-9 w-44 text-sm"
        value={action.type}
        onChange={(e) => onChange(blankAction(e.target.value as RuleAction["type"]))}
      >
        {ACTION_TYPES.map((t) => (
          <option key={t} value={t}>{TYPE_LABELS[t]}</option>
        ))}
      </select>

      {action.type === "setCategory" && (
        <select
          className="input h-9 flex-1 text-sm"
          value={action.categoryId}
          onChange={(e) => onChange({ type: "setCategory", categoryId: e.target.value })}
        >
          <option value="">Select category…</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      )}

      {action.type === "rewriteDescription" && (
        <input
          className="input h-9 flex-1 text-sm"
          placeholder="Clean payee name"
          value={action.to}
          onChange={(e) => onChange({ type: "rewriteDescription", to: e.target.value })}
        />
      )}

      {action.type === "markTransfer" && (
        <span className="flex h-9 items-center text-sm text-muted">No options</span>
      )}

      {action.type === "addTag" && (
        <select
          className="input h-9 flex-1 text-sm"
          value={action.tagId}
          onChange={(e) => {
            const value = e.target.value;
            if (value !== "__create__") {
              onChange({ type: "addTag", tagId: value });
              return;
            }
            setNamingTag(true);
          }}
        >
          <option value="">Select tag…</option>
          <option value="__create__">＋ New tag…</option>
          {tagOptions.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
      )}

      {namingTag && (
        <NewTagModal
          onClose={() => setNamingTag(false)}
          onCreated={(tag) => {
            setNamingTag(false);
            setCreatedTags((prev) => [...prev, tag]);
            onChange({ type: "addTag", tagId: tag.id });
            router.refresh();
          }}
        />
      )}

      {action.type === "split" && (
        <div className="flex-1 space-y-1.5">
          {action.parts.map((part, i) => (
            <div key={i} className="flex items-center gap-2">
              <select
                className="input h-9 flex-1 text-sm"
                value={part.categoryId}
                onChange={(e) =>
                  onChange({
                    ...action,
                    parts: action.parts.map((p, j) => (j === i ? { ...p, categoryId: e.target.value } : p)),
                  })
                }
              >
                <option value="">Select category…</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <input
                className="input h-9 w-20 text-sm"
                type="number"
                min={0}
                step="0.1"
                placeholder="ratio"
                value={part.ratio}
                onChange={(e) =>
                  onChange({
                    ...action,
                    parts: action.parts.map((p, j) => (j === i ? { ...p, ratio: Number(e.target.value) } : p)),
                  })
                }
              />
              {action.parts.length > 2 && (
                <button
                  onClick={() => onChange({ ...action, parts: action.parts.filter((_, j) => j !== i) })}
                  className="btn-ghost h-8 w-8 p-0! text-muted hover:text-expense"
                  title="Remove part"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
          <button
            onClick={() => onChange({ ...action, parts: [...action.parts, { categoryId: "", ratio: 1 }] })}
            className="btn-ghost h-7 text-xs"
          >
            <Plus size={13} /> Add part
          </button>
        </div>
      )}

      {onRemove && (
        <button onClick={onRemove} className="btn-ghost h-8 w-8 p-0! text-muted hover:text-expense" title="Remove action">
          <X size={14} />
        </button>
      )}
    </div>
  );
}
