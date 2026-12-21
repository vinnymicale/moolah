// What the assistant can look up and propose. Each tool names the permission it
// needs, and a member without it is neither offered the tool nor able to run it.

import { z } from "zod";
import { categoryLabel } from "@/app/(app)/transactions/transactions-utils";
import type { Capability } from "@/lib/capabilities";
import { isWriteTool, stageWrite, WRITE_CAPABILITY, type StagedWrite } from "@/lib/chat-writes";
import { addUTCDays, isoDay, parseISODay } from "@/lib/dates";
import { isDemoMode } from "@/lib/demo-guard";
import type { HouseholdContext } from "@/lib/household-context";
import {
  getAccounts,
  getCategories,
  getRecurringRules,
  getTransactionsBetween,
  getNetWorth,
  getBudgetMonth,
  getSavingsGoals,
  getSpendingAnomalies,
  getTopMerchants,
} from "@/lib/queries";

export interface ToolDef {
  name: string;
  requires: Capability;
  description: string;
  parameters: object;
}

const TOOLS: ToolDef[] = [
  {
    name: "get_financial_summary",
    requires: "VIEW_ACCOUNTS",
    description:
      "Get a high-level summary of the user's current financial standing: net worth, account balances, and current month income/expenses.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "get_transactions",
    requires: "VIEW_TRANSACTIONS",
    description:
      "Get transactions for a date range. Use ISO date strings (YYYY-MM-DD). Defaults to the last 30 days if not specified. A refund is an EXPENSE with a negative amount; it reduces spending.",
    parameters: {
      type: "object",
      properties: {
        start_date: { type: "string", description: "Start date (YYYY-MM-DD)" },
        end_date: { type: "string", description: "End date (YYYY-MM-DD)" },
      },
      required: [],
    },
  },
  {
    name: "get_budget_status",
    requires: "VIEW_BUDGETS",
    description:
      "Get the current month's budget status: budgeted vs actual spending per category.",
    parameters: {
      type: "object",
      properties: {
        month: {
          type: "string",
          description: "Month in YYYY-MM format. Defaults to current month.",
        },
      },
      required: [],
    },
  },
  {
    name: "get_savings_goals",
    requires: "VIEW_GOALS",
    description: "Get all active savings goals and their progress.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "get_spending_insights",
    requires: "VIEW_TRENDS",
    description:
      "Get spending anomalies (categories where spending is unusually high this month) and top merchants by spend.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "get_recurring_expenses",
    requires: "VIEW_TRANSACTIONS",
    description:
      "Get all active recurring rules (subscriptions, bills, paychecks, etc.).",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "create_transaction",
    requires: WRITE_CAPABILITY.create_transaction,
    description:
      "Create a new one-time transaction. Use this when the user wants to log income or an expense.",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["INCOME", "EXPENSE"] },
        amount: { type: "number", description: "Amount in dollars (positive)" },
        date: { type: "string", description: "Date (YYYY-MM-DD)" },
        description: { type: "string", description: "Transaction description" },
        note: { type: "string", description: "Optional note" },
        category_name: {
          type: "string",
          description: "Category name to find and assign. Optional.",
        },
        account_name: {
          type: "string",
          description: "Account name to find and assign. Optional.",
        },
        cleared: {
          type: "boolean",
          description: "Whether the transaction is cleared. Defaults to true.",
        },
      },
      required: ["type", "amount", "date", "description"],
    },
  },
  {
    name: "create_recurring_rule",
    requires: WRITE_CAPABILITY.create_recurring_rule,
    description:
      "Create a new recurring income or expense rule (e.g. monthly Netflix subscription, biweekly paycheck).",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["INCOME", "EXPENSE"] },
        amount: { type: "number", description: "Amount in dollars (positive)" },
        description: { type: "string" },
        frequency: {
          type: "string",
          enum: ["DAILY", "WEEKLY", "BIWEEKLY", "MONTHLY", "YEARLY"],
        },
        interval: {
          type: "number",
          description: "Every N units of frequency. Defaults to 1.",
        },
        start_date: { type: "string", description: "Start date (YYYY-MM-DD)" },
        day_of_month: {
          type: "number",
          description:
            "Day of month for MONTHLY/YEARLY (1-31). Optional.",
        },
        category_name: { type: "string", description: "Category name. Optional." },
        account_name: { type: "string", description: "Account name. Optional." },
      },
      required: ["type", "amount", "description", "frequency", "start_date"],
    },
  },
  {
    name: "set_budget",
    requires: WRITE_CAPABILITY.set_budget,
    description: "Set a monthly budget limit for a spending category.",
    parameters: {
      type: "object",
      properties: {
        category_name: { type: "string" },
        limit: { type: "number", description: "Monthly limit in dollars" },
        month: {
          type: "string",
          description: "Month (YYYY-MM). Defaults to current month.",
        },
      },
      required: ["category_name", "limit"],
    },
  },
];

export interface ToolRun {
  ctx: HouseholdContext;
  /** The user's own calendar day. */
  today: string;
  /** Collects the changes the user will be asked to confirm. */
  staged: StagedWrite[];
}

export function toolsFor(ctx: HouseholdContext): ToolDef[] {
  return TOOLS.filter((t) => ctx.can(t.requires));
}

// Keeps a "show me everything" request from sending years of history to the
// provider, which is slow, costly, and past some models' limits.
const MAX_TRANSACTIONS = 400;

const isoDate = z.string().refine((s) => {
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && isoDay(d) === s;
}, "Dates must be real days written YYYY-MM-DD");
const rangeArgs = z.object({ start_date: isoDate.optional(), end_date: isoDate.optional() });
const monthArgs = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Months must be written YYYY-MM").optional(),
});

/** What the model is told when a call fails. Internals stay in the log. */
function toolError(err: unknown): string {
  if (err instanceof z.ZodError) return err.issues.map((i) => i.message).join("; ");
  console.error("[chat] tool failed:", err);
  return "That lookup failed.";
}

export async function executeTool(
  name: string,
  args: Record<string, unknown> | null,
  { ctx, today, staged }: ToolRun,
): Promise<string> {
  const { householdId } = ctx;
  const def = TOOLS.find((t) => t.name === name);
  if (!def) return JSON.stringify({ error: `Unknown tool: ${name}` });
  if (!ctx.can(def.requires)) {
    return JSON.stringify({ error: "This user doesn't have permission for that." });
  }
  if (!args) return JSON.stringify({ error: "The arguments weren't valid JSON." });

  if (isWriteTool(name)) {
    if (isDemoMode()) {
      return JSON.stringify({ success: false, error: "This is a read-only demo. Changes are disabled." });
    }
    // Nothing is written here. The call is validated and resolved into a
    // descriptor the user confirms in the panel; /api/chat/confirm commits it.
    try {
      const outcome = await stageWrite(name, args, householdId, today);
      if (outcome.staged) staged.push(outcome.staged);
      return outcome.toolResult;
    } catch (err) {
      return JSON.stringify({ error: toolError(err) });
    }
  }

  try {
    switch (name) {
      case "get_financial_summary": {
        const [netWorth, accounts] = await Promise.all([
          getNetWorth(householdId),
          getAccounts(householdId),
        ]);
        const txns = ctx.can("VIEW_TRANSACTIONS")
          ? await getTransactionsBetween(householdId, `${today.slice(0, 7)}-01`, today)
          : null;
        const total = (type: string) =>
          (txns ?? []).filter((t) => t.type === type && !t.effectiveTransfer).reduce((s, t) => s + t.amount, 0);
        return JSON.stringify({
          net_worth: netWorth.net,
          assets: netWorth.assets,
          liabilities: netWorth.liabilities,
          accounts: accounts.map((a) => ({
            name: a.name,
            type: a.type,
            balance: a.currentBalance,
            is_asset: a.isAsset,
          })),
          current_month: txns && {
            income: total("INCOME"),
            expenses: total("EXPENSE"),
            net: total("INCOME") - total("EXPENSE"),
          },
        });
      }

      case "get_transactions": {
        const range = rangeArgs.parse(args);
        const end = range.end_date || today;
        const start = range.start_date || isoDay(addUTCDays(parseISODay(end), -30));
        const [txns, categories, accounts] = await Promise.all([
          getTransactionsBetween(householdId, start, end),
          getCategories(householdId),
          getAccounts(householdId),
        ]);
        const catMap = new Map(categories.map((c) => [c.id, c.name]));
        const accMap = new Map(accounts.map((a) => [a.id, a.name]));
        return JSON.stringify({
          total_matching: txns.length,
          // Newest first, so a cap drops the oldest.
          ...(txns.length > MAX_TRANSACTIONS
            ? { note: `Only the ${MAX_TRANSACTIONS} most recent are listed. Ask for a shorter range for the rest.` }
            : {}),
          transactions: txns.slice(0, MAX_TRANSACTIONS).map((t) => ({
            date: t.date,
            type: t.type,
            amount: t.amount,
            description: t.description,
            category: categoryLabel(t, catMap) || null,
            account: t.accountId ? accMap.get(t.accountId) : null,
            cleared: t.cleared,
            transfer: t.effectiveTransfer,
          })),
        });
      }

      case "get_budget_status": {
        const monthStr = monthArgs.parse(args).month || today.slice(0, 7);
        const lines = await getBudgetMonth(householdId, `${monthStr}-01`);
        return JSON.stringify(
          lines.map((l) => ({
            category: l.name,
            budgeted: l.limit,
            rollover_carryover: l.carryover,
            spent: l.actual,
            remaining: l.effectiveLimit - l.actual,
            over_budget: l.actual > l.effectiveLimit,
          })),
        );
      }

      case "get_savings_goals": {
        const goals = await getSavingsGoals(householdId);
        return JSON.stringify(
          goals.map((g) => ({
            name: g.name,
            target: g.targetAmount,
            saved: g.currentAmount,
            progress_pct: g.targetAmount > 0 ? Math.round((g.currentAmount / g.targetAmount) * 100) : 0,
            target_date: g.targetDate,
          })),
        );
      }

      case "get_spending_insights": {
        const [anomalies, merchants] = await Promise.all([
          getSpendingAnomalies(householdId, today),
          getTopMerchants(householdId, today, 10),
        ]);
        return JSON.stringify({ anomalies, top_merchants: merchants });
      }

      case "get_recurring_expenses": {
        const rules = await getRecurringRules(householdId);
        const [categories, accounts] = await Promise.all([
          getCategories(householdId),
          getAccounts(householdId),
        ]);
        const catMap = new Map(categories.map((c) => [c.id, c.name]));
        const accMap = new Map(accounts.map((a) => [a.id, a.name]));
        return JSON.stringify(
          rules.map((r) => ({
            description: r.description,
            type: r.type,
            amount: r.amount,
            frequency: r.frequency,
            interval: r.interval,
            category: r.categoryId ? catMap.get(r.categoryId) : null,
            account: r.accountId ? accMap.get(r.accountId) : null,
          })),
        );
      }

      default:
        return JSON.stringify({ error: `Unknown tool: ${name}` });
    }
  } catch (err) {
    return JSON.stringify({ error: toolError(err) });
  }
}
