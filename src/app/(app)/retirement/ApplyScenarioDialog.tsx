"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { applyScenarioAction } from "@/actions/retirement-scenarios";
import { Modal } from "@/components/Modal";
import { formatUSDWhole } from "@/lib/money";
import { describeChanges, pruneOverrides, type ScenarioOverrides } from "@/lib/retirement-plan/scenario";
import type { SimInput } from "@/lib/retirement-plan/types";
import { useRequest } from "./card-forms";

/**
 * Says what making a scenario the plan would change, then does it. Render it
 * only while it's wanted, and keep `onClose` stable: Modal takes focus back
 * to its first button whenever that changes.
 */
export function ApplyScenarioDialog({
  plan,
  overrides,
  onClose,
  onApplied,
}: {
  plan: SimInput;
  overrides: ScenarioOverrides;
  onClose: () => void;
  onApplied: () => void;
}) {
  const router = useRouter();
  const { busy, error, send } = useRequest();

  // The server refuses ids of people and items that have since been deleted.
  const applied = pruneOverrides(plan, overrides);
  // Savings and items get their own wording, so they stay out of the list of changes.
  const { extraMonthlySavings: extra = 0, stopContributing = false, items = {}, ...rest } = applied;
  const changes = describeChanges(plan, rest);
  const removed = plan.items.filter((item) => items[item.id] === false);
  const changesPlan = changes.length > 0 || removed.length > 0;

  const apply = () =>
    send(
      () => applyScenarioAction(applied),
      () => {
        onApplied();
        router.refresh();
      },
    );

  return (
    <Modal open onClose={onClose} title="Make this the plan" widthClass="max-w-md">
      <div className="space-y-4 text-sm">
        {changesPlan ? (
          <>
            <p>This changes the plan for everyone in your household.</p>
            <ul className="space-y-2">
              {changes.map(({ label, from, to }, index) => (
                // Two people can share a name, and so a label.
                <li key={index} className="wrap-anywhere">
                  {label}: <span className="text-muted">{from} to</span> <span className="font-medium">{to}</span>
                </li>
              ))}
              {removed.map((item) => (
                <li key={item.id} className="wrap-anywhere">
                  {item.name} <span className="font-medium">will be removed</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>Nothing in this scenario would change your plan.</p>
        )}

        {stopContributing ? (
          <p className="text-muted">Stopping contributions isn&apos;t applied. Your contributions stay as they are.</p>
        ) : (
          extra !== 0 && (
            <p className="text-muted">
              Extra savings aren&apos;t applied. To save {formatUSDWhole(Math.abs(extra))} {extra > 0 ? "more" : "less"} a
              month,{" "}
              <Link href="/retirement?tab=details#contributions" className="underline underline-offset-4">
                change your contributions
              </Link>
              .
            </p>
          )
        )}

        {error && (
          <p role="alert" className="text-expense">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>
            {changesPlan ? "Cancel" : "Close"}
          </button>
          {changesPlan && (
            <button type="button" className="btn-primary" disabled={busy} onClick={apply}>
              {busy ? "Saving..." : "Make this the plan"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
