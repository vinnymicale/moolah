"use server";

// Budget suggestions: compute a suggested monthly budget per expense category
// from saved recurring rules plus recurring charges detected in transaction
// history, and batch-apply the amounts the user accepts.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { ForbiddenError } from "@/lib/forbidden";
import { isDemoMode } from "@/lib/demo-guard";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { toNumber, toCents, fromCents } from "@/lib/money";
import { isoDay, parseISODay, startOfUTCMonth, addUTCMonths } from "@/lib/dates";
import { detectRecurringCandidates } from "@/lib/recurring-suggestions";
import { flattenAsOf, versionsInclude } from "@/lib/recurring-versions";
import {
  buildBudgetSuggestions,
  type BudgetSuggestionsDTO,
  type RuleForBudget,
  type SuggestedCategoryDTO,
} from "@/lib/budget-suggestions";
import { DEMO_BUDGET_SUGGESTIONS } from "@/lib/demo-data";

const monthSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid month");

const getSchema = z.object({ month: monthSchema });

type GetResult = { ok: true; data: BudgetSuggestionsDTO } | { ok: false; error: string };

export async function getBudgetSuggestionsAction(input: { month: string }): Promise<GetResult> {
  const parsed = getSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid month" };

  if (isDemoMode()) return { ok: true, data: DEMO_BUDGET_SUGGESTIONS };

  try {
    const { householdId } = await requireCapability("VIEW_BUDGETS");
    const monthStart = startOfUTCMonth(parseISODay(parsed.data.month));
    const since = startOfUTCMonth(addUTCMonths(monthStart, -12));

    const [rules, txns, cats, budgets] = await Promise.all([
      prisma.recurringRule.findMany({ where: { householdId }, include: versionsInclude }),
      prisma.transaction.findMany({
        where: { householdId, deletedAt: null, isTransfer: false, date: { gte: since } },
        select: {
          date: true,
          description: true,
          amount: true,
          type: true,
          categoryId: true,
          accountId: true,
          recurringRuleId: true,
          splits: { select: { categoryId: true, amount: true } },
        },
        orderBy: { date: "asc" },
      }),
      prisma.category.findMany({
        where: { householdId, kind: "EXPENSE" },
        select: { id: true, name: true, color: true, icon: true },
      }),
      prisma.budget.findMany({ where: { householdId, month: monthStart } }),
    ]);

    // Dedupe detection against every rule the user has (any type/state) plus
    // descriptions of transactions already linked to a rule - same approach
    // as the Recurring page's suggestion list.
    const linkedDescriptions = txns.filter((t) => t.recurringRuleId).map((t) => t.description);
    const existingDescriptions = [...rules.map((r) => r.description), ...linkedDescriptions];

    const detected = detectRecurringCandidates(
      txns.map((t) => ({
        date: isoDay(t.date),
        description: t.description,
        amount: toNumber(t.amount),
        type: t.type as "INCOME" | "EXPENSE",
        categoryId: t.categoryId,
        accountId: t.accountId,
        recurringRuleId: t.recurringRuleId,
      })),
      { existingDescriptions, limit: 100 },
    );

    // Only active rules contribute amounts: not archived, not ended before
    // the target month (an ended subscription shouldn't inflate the budget).
    // The version in force at the start of the target month, so budgeting a
    // past month uses the amounts that applied back then.
    const activeRules: RuleForBudget[] = rules
      .filter((r) => !r.archived)
      .map((r) => flattenAsOf(r, monthStart))
      .filter((r) => !r.endDate || r.endDate >= monthStart)
      .map((r) => ({
        id: r.id,
        description: r.description,
        amount: r.amount,
        type: r.type as "INCOME" | "EXPENSE",
        categoryId: r.categoryId,
        frequency: r.frequency as RuleForBudget["frequency"],
        interval: r.interval,
        startDate: isoDay(r.startDate),
      }));

    // Total expense spend per category for the 6 full months before the
    // target month, so the rollup can suggest typical variable spending.
    // Includes rule-linked transactions; the rollup subtracts the recurring
    // total itself, leaving only the variable residual.
    const windowStart = startOfUTCMonth(addUTCMonths(monthStart, -6));
    const totalsByCat = new Map<string, number[]>();
    // Per-category merchant rollup of the non-recurring spend in the same
    // window, so the UI can show what's behind a typical-spending amount.
    // Skips rule-linked transactions and descriptions the rules/detector
    // already claim as recurring.
    const recurringDescs = new Set(
      [...rules.map((r) => r.description), ...detected.map((d) => d.description)].map((d) =>
        d.trim().toUpperCase(),
      ),
    );
    const merchantsByCat = new Map<string, Map<string, { description: string; totalCents: number; count: number }>>();
    for (const t of txns) {
      if (t.type !== "EXPENSE") continue;
      if (t.date < windowStart || t.date >= monthStart) continue;
      const monthIdx =
        (t.date.getUTCFullYear() - windowStart.getUTCFullYear()) * 12 +
        (t.date.getUTCMonth() - windowStart.getUTCMonth());
      const descKey = t.description.trim().toUpperCase();
      for (const { categoryId, amount } of t.splits.length > 0 ? t.splits : [t]) {
        if (!categoryId) continue;
        const totals = totalsByCat.get(categoryId) ?? totalsByCat.set(categoryId, [0, 0, 0, 0, 0, 0]).get(categoryId)!;
        totals[monthIdx] += toNumber(amount);

        if (t.recurringRuleId || recurringDescs.has(descKey)) continue;
        const merchants = merchantsByCat.get(categoryId) ?? merchantsByCat.set(categoryId, new Map()).get(categoryId)!;
        const entry = merchants.get(descKey) ?? { description: t.description, totalCents: 0, count: 0 };
        entry.totalCents += toCents(toNumber(amount));
        entry.count += 1;
        merchants.set(descKey, entry);
      }
    }
    const variableSpend = [...totalsByCat.entries()].map(([categoryId, monthlyTotals]) => ({
      categoryId,
      monthlyTotals,
      topExpenses: [...(merchantsByCat.get(categoryId)?.values() ?? [])]
        .sort((a, b) => b.totalCents - a.totalCents)
        .slice(0, 5)
        .map((m) => ({ description: m.description, total: fromCents(m.totalCents), count: m.count })),
    }));

    const suggestions = buildBudgetSuggestions({
      rules: activeRules,
      detected,
      monthISO: isoDay(monthStart),
      variableSpend,
    });

    const catById = new Map(cats.map((c) => [c.id, c]));
    const limitByCat = new Map(budgets.map((b) => [b.categoryId, toNumber(b.limit)]));

    const categories: SuggestedCategoryDTO[] = [];
    for (const s of suggestions.categories) {
      const cat = catById.get(s.categoryId);
      if (!cat) continue; // non-expense or deleted category
      categories.push({
        ...s,
        name: cat.name,
        color: cat.color,
        icon: cat.icon,
        currentLimit: limitByCat.get(s.categoryId) ?? 0,
        recentTotals: (totalsByCat.get(s.categoryId) ?? [0, 0, 0, 0, 0, 0]).map(
          (t) => fromCents(toCents(t)),
        ),
      });
    }

    return { ok: true, data: { categories, uncategorizedCount: suggestions.uncategorized.length } };
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: e.message };
    console.error("Budget suggestions failed:", e);
    return { ok: false, error: "Couldn't build suggestions. Please try again." };
  }
}

const applySchema = z.object({
  month: monthSchema,
  entries: z
    .array(
      z.object({
        categoryId: z.string().min(1),
        limit: z.number().positive("Budget must be positive"),
      }),
    )
    .min(1, "Nothing to apply"),
});

export async function applyBudgetSuggestionsAction(input: {
  month: string;
  entries: { categoryId: string; limit: number }[];
}): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };

  return run(async () => {
    const { month, entries } = applySchema.parse(input);
    const { householdId } = await requireCapability("MANAGE_BUDGETS");
    const monthStart = startOfUTCMonth(parseISODay(month));

    const ids = [...new Set(entries.map((e) => e.categoryId))];
    const owned = await prisma.category.findMany({
      where: { householdId, id: { in: ids } },
      select: { id: true },
    });
    if (owned.length !== ids.length) throw new UserError("Category not found");

    await prisma.$transaction(
      entries.map((e) =>
        prisma.budget.upsert({
          where: { householdId_categoryId_month: { householdId, categoryId: e.categoryId, month: monthStart } },
          update: { limit: e.limit },
          create: { householdId, categoryId: e.categoryId, month: monthStart, limit: e.limit },
        }),
      ),
    );

    revalidatePath("/budgets");
    revalidatePath("/trends");
    revalidatePath("/");
  });
}
