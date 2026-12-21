"use server";

// Trying rules on existing transactions: preview, apply, undo. Editing the rules
// themselves is in ./rules.

import { revalidatePath } from "next/cache";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { recordAudit } from "@/lib/audit";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { toCents } from "@/lib/money";
import { matchTransfers } from "@/lib/plaid-sync";
import {
  evaluateRules,
  splitByRatio,
  withLiveReferences,
  type RuleAction,
  type RuleCondition,
  type RuleLike,
  type TxnFacts,
} from "@/lib/rules";

// How far back the preview/backfill look. Keeps the dry run snappy and bounds
// the backfill on large histories.
const LOOKBACK_DAYS = 365;

// How many changed rows the preview lists in full. The rest are counted.
const SAMPLE_LIMIT = 8;

async function loadRules(householdId: string, ruleId?: string): Promise<RuleLike[]> {
  const [rows, categories, tags] = await Promise.all([
    prisma.rule.findMany({
      where: { householdId, ...(ruleId ? { id: ruleId } : {}) },
      orderBy: { priority: "asc" },
    }),
    prisma.category.findMany({ where: { householdId }, select: { id: true } }),
    prisma.tag.findMany({ where: { householdId }, select: { id: true } }),
  ]);
  const rules = rows.map((r) => ({
    id: r.id,
    priority: r.priority,
    enabled: r.enabled,
    conditions: r.conditions as unknown as RuleCondition[],
    actions: r.actions as unknown as RuleAction[],
  }));
  return withLiveReferences(rules, {
    categoryIds: new Set(categories.map((c) => c.id)),
    tagIds: new Set(tags.map((t) => t.id)),
  });
}

// A single-rule run still has to respect the enabled flag, but a disabled rule
// the user explicitly asked to run is a no-op rather than an error, matching
// what "apply all" does with it.
async function loadRulesForRun(householdId: string, ruleId?: string): Promise<RuleLike[]> {
  if (!ruleId) return loadRules(householdId);
  const rules = await loadRules(householdId, ruleId);
  if (rules.length === 0) throw new UserError("Rule not found");
  return rules;
}

/** One field a rule would change on a sample row, with both sides shown. */
export interface PreviewChange {
  field: string;
  /** Current value, or null where the row has nothing there yet. */
  before: string | null;
  after: string;
}

export interface PreviewSample {
  description: string;
  date: string;
  amount: number;
  changes: PreviewChange[];
}

export interface RulePreview {
  ok: true;
  wouldCategorize: number;
  wouldRename: number;
  wouldMarkTransfer: number;
  wouldSplit: number;
  wouldTag: number;
  // A few example rows for the user to sanity-check.
  samples: PreviewSample[];
  /** Rows that would change beyond the ones listed in `samples`. */
  moreSamples: number;
}

/**
 * "Groceries 60% / Household 40%". Ratios are relative rather than normalized,
 * so they get divided by their own total before being shown as percentages.
 */
function splitLabel(parts: { categoryId: string; ratio: number }[], names: Map<string, string>): string {
  const total = parts.reduce((sum, p) => sum + p.ratio, 0);
  return parts
    .map((p) => {
      const pct = total > 0 ? Math.round((p.ratio / total) * 100) : 0;
      return `${names.get(p.categoryId) ?? "Unknown"} ${pct}%`;
    })
    .join(" / ");
}

/**
 * Dry run: report what applying the rules would do. No writes. Pass a ruleId to
 * scope the run to that one rule instead of the whole list.
 */
export async function previewRulesAction(ruleId?: string): Promise<RulePreview | { ok: false; error: string }> {
  if (isDemoMode()) {
    return { ok: true, wouldCategorize: 0, wouldRename: 0, wouldMarkTransfer: 0, wouldSplit: 0, wouldTag: 0, samples: [], moreSamples: 0 };
  }
  try {
    const { householdId } = await requireCapability("VIEW_RULES");
    const rules = await loadRulesForRun(householdId, ruleId);
    if (rules.length === 0) {
      return { ok: true, wouldCategorize: 0, wouldRename: 0, wouldMarkTransfer: 0, wouldSplit: 0, wouldTag: 0, samples: [], moreSamples: 0 };
    }

    const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000);
    const txns = await prisma.transaction.findMany({
      where: { householdId, deletedAt: null, date: { gte: since } },
      select: {
        description: true,
        date: true,
        amount: true,
        accountId: true,
        type: true,
        categoryId: true,
        isTransfer: true,
        category: { select: { name: true } },
        splits: { select: { id: true } },
        tags: { select: { id: true, name: true } },
      },
      orderBy: { date: "desc" },
    });

    // Names, not just ids: the preview shows what a change reads as, and a rule
    // can point at a category or tag that no longer exists.
    const [liveTags, liveCategories] = await Promise.all([
      prisma.tag.findMany({ where: { householdId }, select: { id: true, name: true } }),
      prisma.category.findMany({ where: { householdId }, select: { id: true, name: true } }),
    ]);
    const tagNames = new Map(liveTags.map((t) => [t.id, t.name]));
    const categoryNames = new Map(liveCategories.map((c) => [c.id, c.name]));

    let wouldCategorize = 0;
    let wouldRename = 0;
    let wouldMarkTransfer = 0;
    let wouldSplit = 0;
    let wouldTag = 0;
    const samples: PreviewSample[] = [];
    let changedRows = 0;

    for (const t of txns) {
      const facts: TxnFacts = {
        description: t.description,
        amountDollars: Number(t.amount),
        accountId: t.accountId,
        type: t.type,
      };
      const effect = evaluateRules(facts, rules);
      const changes: PreviewChange[] = [];
      // Categorize only counts where we'd actually fill an empty category.
      if (effect.categoryId && t.categoryId == null && t.splits.length === 0) {
        wouldCategorize++;
        changes.push({
          field: "Category",
          before: t.category?.name ?? null,
          after: categoryNames.get(effect.categoryId) ?? "Unknown category",
        });
      }
      if (effect.description && effect.description !== t.description) {
        wouldRename++;
        changes.push({ field: "Description", before: t.description, after: effect.description });
      }
      if (effect.markTransfer && !t.isTransfer) {
        wouldMarkTransfer++;
        changes.push({ field: "Transfer", before: "No", after: "Yes" });
      }
      if (effect.splits && t.splits.length === 0) {
        wouldSplit++;
        changes.push({
          field: "Split",
          before: t.category?.name ?? null,
          after: splitLabel(effect.splits, categoryNames),
        });
      }
      const newTagIds = (effect.addTagIds ?? []).filter(
        (id) => tagNames.has(id) && !t.tags.some((x) => x.id === id),
      );
      if (newTagIds.length > 0) {
        wouldTag++;
        const added = newTagIds.map((id) => tagNames.get(id)!);
        changes.push({
          field: "Tags",
          before: t.tags.length > 0 ? t.tags.map((x) => x.name).join(", ") : null,
          after: [...t.tags.map((x) => x.name), ...added].join(", "),
        });
      }
      if (changes.length > 0) {
        changedRows++;
        if (samples.length < SAMPLE_LIMIT) {
          samples.push({
            description: t.description,
            date: t.date.toISOString().slice(0, 10),
            amount: Number(t.amount),
            changes,
          });
        }
      }
    }

    return {
      ok: true,
      wouldCategorize,
      wouldRename,
      wouldMarkTransfer,
      wouldSplit,
      wouldTag,
      samples,
      moreSamples: Math.max(0, changedRows - samples.length),
    };
  } catch (e) {
    if (e instanceof UserError) return { ok: false, error: e.message };
    console.error("previewRules failed:", e);
    return { ok: false, error: "Could not preview rules. Please try again." };
  }
}
export interface ApplyResult {
  ok: true;
  categorized: number;
  renamed: number;
  transfersMarked: number;
  split: number;
  tagged: number;
  /** Set when the run changed something, so the UI can offer an undo. */
  runId?: string;
}

const EMPTY_APPLY: ApplyResult = {
  ok: true,
  categorized: 0,
  renamed: 0,
  transfersMarked: 0,
  split: 0,
  tagged: 0,
};

// The prior state of one transaction, captured before the run writes over it.
// Only the fields this run is about to change are recorded, so undo restores
// exactly what it took and leaves everything else alone.
type PriorState = Omit<Prisma.RuleRunChangeCreateManyInput, "runId" | "id">;

interface PlannedWrite {
  id: string;
  data: Prisma.TransactionUncheckedUpdateInput;
  splits: { categoryId: string; amountCents: number }[];
  prior: PriorState;
}

// Long enough for a year of history on a small server.
const APPLY_TIMEOUT_MS = 60_000;

/**
 * Run enabled rules over existing transactions - all of them, or just `ruleId`
 * when the user applies a single row. Never overwrites a category the user set
 * by hand (only fills empty categories). Marked transfers are then paired via
 * matchTransfers. Returns per-effect counts plus a run id to undo with.
 */
export async function applyRulesAction(ruleId?: string): Promise<ApplyResult | { ok: false; error: string }> {
  if (isDemoMode()) return EMPTY_APPLY;
  try {
    const { householdId, userId } = await requireCapability("MANAGE_RULES");
    const rules = await loadRulesForRun(householdId, ruleId);
    if (rules.length === 0) return EMPTY_APPLY;

    const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000);
    const txns = await prisma.transaction.findMany({
      where: { householdId, deletedAt: null, date: { gte: since } },
      select: {
        id: true,
        description: true,
        amount: true,
        accountId: true,
        type: true,
        categoryId: true,
        isTransfer: true,
        transferPeerId: true,
        splits: { select: { id: true } },
        tags: { select: { id: true } },
      },
    });

    const counts = { categorized: 0, renamed: 0, transfersMarked: 0, split: 0, tagged: 0 };
    const planned: PlannedWrite[] = [];

    for (const t of txns) {
      const facts: TxnFacts = {
        description: t.description,
        amountDollars: Number(t.amount),
        accountId: t.accountId,
        type: t.type,
      };
      const effect = evaluateRules(facts, rules);
      const data: Prisma.TransactionUncheckedUpdateInput = {};
      const prior: PriorState = { transactionId: t.id };

      if (effect.description && effect.description !== t.description) {
        data.description = effect.description;
        prior.hadDescription = true;
        prior.prevDescription = t.description;
        prior.newDescription = effect.description;
        counts.renamed++;
      }
      if (effect.markTransfer && !t.isTransfer) {
        data.isTransfer = true;
        prior.hadTransfer = true;
        prior.prevIsTransfer = false;
        prior.prevTransferPeerId = t.transferPeerId;
        counts.transfersMarked++;
      }

      const newTagIds = (effect.addTagIds ?? []).filter((id) => !t.tags.some((x) => x.id === id));
      if (newTagIds.length > 0) {
        data.tags = { connect: newTagIds.map((id) => ({ id })) };
        prior.addedTagIds = newTagIds;
        counts.tagged++;
      }

      // A transaction that is already split keeps its parts. Otherwise a split
      // takes precedence over a single category, and a category only ever fills
      // an empty one.
      let splits: PlannedWrite["splits"] = [];
      if (t.splits.length === 0) {
        if (effect.splits) {
          splits = splitByRatio(toCents(t.amount), effect.splits).filter((p) => p.amountCents > 0);
        }
        if (splits.length > 0) {
          data.categoryId = null;
          prior.hadCategory = true;
          prior.prevCategoryId = t.categoryId;
          prior.createdSplits = true;
          counts.split++;
        } else if (effect.categoryId && t.categoryId == null) {
          data.categoryId = effect.categoryId;
          prior.hadCategory = true;
          prior.prevCategoryId = null;
          prior.newCategoryId = effect.categoryId;
          counts.categorized++;
        }
      }

      if (Object.keys(data).length > 0) planned.push({ id: t.id, data, splits, prior });
    }

    // All or nothing: a run that stopped halfway would leave changes with no
    // record to undo them by.
    let runId: string | undefined;
    if (planned.length > 0) {
      runId = await prisma.$transaction(
        async (tx) => {
          const changes: PriorState[] = [];
          for (const { id, data, splits, prior } of planned) {
            await tx.transaction.update({ where: { id }, data });
            if (splits.length > 0) {
              const created = await tx.transactionSplit.createManyAndReturn({
                data: splits.map((p) => ({
                  transactionId: id,
                  categoryId: p.categoryId,
                  amount: p.amountCents / 100,
                })),
                select: { id: true },
              });
              prior.createdSplitIds = created.map((c) => c.id);
            }
            changes.push(prior);
          }

          if (counts.transfersMarked > 0) {
            // Pairing touches rows the rules didn't, so record those as well.
            for (const pair of await matchTransfers(householdId, tx)) {
              for (const transactionId of [pair.expenseId, pair.incomeId]) {
                changes.push({ transactionId, hadTransfer: true, prevIsTransfer: false });
              }
            }
          }

          const created = await tx.ruleRun.create({
            data: { householdId, ruleId: ruleId ?? null },
            select: { id: true },
          });
          await tx.ruleRunChange.createMany({ data: changes.map((c) => ({ ...c, runId: created.id })) });
          return created.id;
        },
        { timeout: APPLY_TIMEOUT_MS, maxWait: 10_000 },
      );
    }

    // A run touches many rows; the audit records the run once with its totals
    // rather than one entry per transaction.
    await recordAudit({
      householdId,
      actorId: userId,
      action: "rule.run",
      entityType: "RuleRun",
      entityId: runId,
      summary: `${planned.length} transaction(s) changed`,
    });

    revalidatePath("/categories");
    revalidatePath("/transactions");
    revalidatePath("/");
    return { ok: true, ...counts, runId };
  } catch (e) {
    if (e instanceof UserError) return { ok: false, error: e.message };
    console.error("applyRules failed:", e);
    return { ok: false, error: "Could not apply rules. Please try again." };
  }
}

/**
 * Restore every transaction a run changed to the state it had before. A field
 * someone has edited since the run is left as they set it. Undoing is itself
 * recorded (undoneAt) so the same run can't be replayed backwards twice.
 */
export async function undoRuleRunAction(runId: string): Promise<ActionResult> {
  return run(async () => {
    if (isDemoMode()) throw new UserError("This is a read-only demo. Changes are disabled.");
    const { householdId } = await requireCapability("MANAGE_RULES");

    const ruleRun = await prisma.ruleRun.findFirst({
      where: { id: runId, householdId },
      include: { changes: true },
    });
    if (!ruleRun) throw new UserError("That run is no longer available.");
    if (ruleRun.undoneAt) throw new UserError("That run was already undone.");

    await prisma.$transaction(
      async (tx) => {
        // Scoped to the household, so a run can only ever reach its own rows.
        const rows = await tx.transaction.findMany({
          where: { householdId, id: { in: ruleRun.changes.map((c) => c.transactionId) } },
          select: { id: true, description: true, categoryId: true, splits: { select: { id: true } } },
        });
        const byId = new Map(rows.map((r) => [r.id, r]));
        // The category an undo restores may have been deleted since.
        const categories = new Set(
          (await tx.category.findMany({ where: { householdId }, select: { id: true } })).map((c) => c.id),
        );

        for (const c of ruleRun.changes) {
          const now = byId.get(c.transactionId);
          if (!now) continue;
          const data: Prisma.TransactionUncheckedUpdateInput = {};

          // Runs from before new values were recorded are restored as they were.
          if (c.hadDescription && c.prevDescription !== null) {
            if (c.newDescription === null || now.description === c.newDescription) {
              data.description = c.prevDescription;
            }
          }
          if (c.hadCategory) {
            const prev = c.prevCategoryId && categories.has(c.prevCategoryId) ? c.prevCategoryId : null;
            if (c.createdSplits) {
              const current = now.splits.map((s) => s.id).sort().join();
              const untouched = c.createdSplitIds.length === 0 || current === [...c.createdSplitIds].sort().join();
              if (untouched && now.categoryId === null) {
                await tx.transactionSplit.deleteMany({ where: { transactionId: now.id } });
                data.categoryId = prev;
              }
            } else if (c.newCategoryId === null || now.categoryId === c.newCategoryId) {
              data.categoryId = prev;
            }
          }
          if (c.hadTransfer) {
            data.isTransfer = c.prevIsTransfer ?? false;
            data.transferPeerId = c.prevTransferPeerId;
          }
          if (c.addedTagIds.length > 0) {
            data.tags = { disconnect: c.addedTagIds.map((id) => ({ id })) };
          }
          if (Object.keys(data).length > 0) await tx.transaction.update({ where: { id: now.id }, data });
        }
        await tx.ruleRun.update({ where: { id: ruleRun.id }, data: { undoneAt: new Date() } });
      },
      { timeout: APPLY_TIMEOUT_MS, maxWait: 10_000 },
    );

    revalidatePath("/categories");
    revalidatePath("/transactions");
    revalidatePath("/");
  });
}
