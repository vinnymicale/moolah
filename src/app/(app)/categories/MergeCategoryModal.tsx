"use client";

import { useState, useTransition } from "react";
import { mergeCategoriesAction } from "@/actions/categories";
import { Modal } from "@/components/Modal";
import type { CategoryDTO } from "@/lib/queries";

export function MergeCategoryModal({
  source,
  categories,
  onClose,
}: {
  source: CategoryDTO;
  categories: CategoryDTO[];
  onClose: () => void;
}) {
  const [targetId, setTargetId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const targets = categories.filter((c) => c.id !== source.id && c.kind === source.kind);

  const merge = () =>
    start(async () => {
      setError(null);
      const res = await mergeCategoriesAction(source.id, targetId);
      if (res.ok) onClose();
      else setError(res.error);
    });

  return (
    <Modal open onClose={onClose} title={`Merge "${source.name}"`} widthClass="max-w-md">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Its transactions, budgets, recurring items, subcategories and rules move to the category you pick, and
          future imports go there too. Budgets for the same month are added together. &ldquo;{source.name}&rdquo; is
          then deleted, which can&apos;t be undone.
        </p>
        <div>
          <label className="label" htmlFor="merge-target">Merge into</label>
          <select id="merge-target" className="input" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
            <option value="">Select category…</option>
            {targets.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
        {error && <p role="alert" className="text-sm text-expense">{error}</p>}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="btn-ghost">Cancel</button>
          <button onClick={merge} disabled={pending || !targetId} className="btn-primary">
            {pending ? "Merging…" : "Merge"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
