"use client";

import { useState, useTransition } from "react";
import { createTagAction } from "@/actions/tags";
import { Modal } from "@/components/Modal";

/** Names and creates a tag without leaving what you were doing. */
export function NewTagModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (tag: { id: string; name: string }) => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const create = () =>
    start(async () => {
      setError(null);
      const res = await createTagAction({ name });
      if (res.ok) onCreated({ id: res.id, name: res.name });
      else setError(res.error);
    });

  return (
    <Modal open onClose={onClose} title="New tag" widthClass="max-w-sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
        className="space-y-3"
      >
        <input
          className="input"
          placeholder="e.g. vacation 2026"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="Tag name"
        />
        {error && <p role="alert" className="text-sm text-expense">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-ghost">Cancel</button>
          <button type="submit" disabled={pending || !name.trim()} className="btn-primary">
            Create tag
          </button>
        </div>
      </form>
    </Modal>
  );
}
