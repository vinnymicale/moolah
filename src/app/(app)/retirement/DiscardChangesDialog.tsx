"use client";

import { Modal } from "@/components/Modal";

/** Asked before a scenario's unsaved changes are replaced. Keep `onClose` stable, as for any Modal. */
export function DiscardChangesDialog({
  onDiscard,
  onKeep,
  onClose,
}: {
  onDiscard: () => void;
  onKeep: () => void;
  onClose: () => void;
}) {
  return (
    <Modal open onClose={onClose} title="Discard unsaved changes?" widthClass="max-w-md">
      <p className="text-sm">The changes you were trying haven&apos;t been saved.</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="btn-danger" onClick={onDiscard}>
          Discard
        </button>
        <button type="button" className="btn-primary" onClick={onKeep}>
          Keep editing
        </button>
      </div>
    </Modal>
  );
}
