import type { Capability } from "@/lib/capabilities";
import type { TriggerDef, TriggerGroup } from "./types";

// An alert repeats household data into an inbox or a Discord channel, so it
// needs the same permission as the page that shows that data.
const BY_GROUP: Record<TriggerGroup, Capability[]> = {
  connection: ["VIEW_ACCOUNTS"],
  budgets: ["VIEW_BUDGETS"],
  bills: ["VIEW_TRANSACTIONS"],
  transactions: ["VIEW_TRANSACTIONS"],
  offers: ["VIEW_OFFERS"],
  digest: ["VIEW_TRANSACTIONS", "VIEW_ACCOUNTS"],
};

const BY_TRIGGER: Record<string, Capability[]> = {
  "cc-due": ["VIEW_ACCOUNTS"],
  "low-balance": ["VIEW_ACCOUNTS"],
  "cc-utilization": ["VIEW_ACCOUNTS"],
  "savings-goal": ["VIEW_ACCOUNTS"],
};

export function triggerAllowed(
  trigger: Pick<TriggerDef, "id" | "group">,
  can: (capability: Capability) => boolean,
): boolean {
  return (BY_TRIGGER[trigger.id] ?? BY_GROUP[trigger.group]).every(can);
}
