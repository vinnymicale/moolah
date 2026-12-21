// Action-layer tests for rules.ts. These cover the demo-mode short-circuit,
// schema validation, the assertReferencesOwned guard (a rule must not smuggle
// in another user's category/account ids via its JSON payload), priority
// assignment on create, and the reorder integrity check. Applying and undoing
// rules is covered against a real database in ledger.db.test.ts.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/household", () => ({ requireCapability: vi.fn() }));

const demoMode = { value: false };
vi.mock("@/lib/demo-guard", () => ({ isDemoMode: () => demoMode.value }));

vi.mock("@/lib/plaid-sync", () => ({ matchTransfers: vi.fn(async () => []) }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    rule: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      updateMany: vi.fn(),
    },
    category: { count: vi.fn() },
    financialAccount: { count: vi.fn() },
    tag: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
    transaction: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn() },
    ruleRun: {
      create: vi.fn(async () => ({ id: "run1" })),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    $transaction: vi.fn(async (ops) => (Array.isArray(ops) ? Promise.all(ops) : ops)),
  },
}));

import {
  createRuleAction,
  updateRuleAction,
  setRuleEnabledAction,
  reorderRulesAction,
} from "./rules";
import { applyRulesAction, undoRuleRunAction } from "./rule-runs";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";

const householdMock = vi.mocked(requireCapability);
const rule = vi.mocked(prisma.rule);
const category = vi.mocked(prisma.category);
const account = vi.mocked(prisma.financialAccount);
const txn = vi.mocked(prisma.transaction);
const ruleRun = vi.mocked(prisma.ruleRun);

const setCategoryRule = {
  conditions: [{ type: "descriptionContains" as const, value: "costco" }],
  actions: [{ type: "setCategory" as const, categoryId: "cat1" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  demoMode.value = false;
  householdMock.mockResolvedValue({ userId: "u1", householdId: "h1" } as Awaited<ReturnType<typeof requireCapability>>);
  ruleRun.create.mockResolvedValue({ id: "run1" } as never);
  // The real client returns the created row; the audit call reads its id.
  rule.create.mockResolvedValue({ id: "r1", name: "Groceries" } as never);
});

describe("demo-mode guard", () => {
  beforeEach(() => {
    demoMode.value = true;
  });

  it("createRuleAction is a no-op success in demo mode", async () => {
    expect(await createRuleAction(setCategoryRule)).toEqual({ ok: true });
    expect(householdMock).not.toHaveBeenCalled();
    expect(rule.create).not.toHaveBeenCalled();
  });

  it("applyRulesAction returns zero counts in demo mode", async () => {
    expect(await applyRulesAction()).toEqual({
      ok: true,
      categorized: 0,
      renamed: 0,
      transfersMarked: 0,
      split: 0,
      tagged: 0,
    });
    expect(txn.findMany).not.toHaveBeenCalled();
  });
});

describe("createRuleAction validation", () => {
  it("rejects a rule with no conditions", async () => {
    const result = await createRuleAction({ conditions: [], actions: setCategoryRule.actions });
    expect(result).toEqual({ ok: false, error: "Add at least one condition" });
    expect(rule.create).not.toHaveBeenCalled();
  });

  it("rejects a rule with no actions", async () => {
    const result = await createRuleAction({ conditions: setCategoryRule.conditions, actions: [] });
    expect(result).toEqual({ ok: false, error: "Add at least one action" });
  });

  it("rejects a split action with fewer than two parts", async () => {
    const result = await createRuleAction({
      conditions: setCategoryRule.conditions,
      actions: [{ type: "split", parts: [{ categoryId: "c1", ratio: 1 }] }],
    });
    expect(result).toEqual({ ok: false, error: "A split needs at least two parts" });
  });
});

describe("createRuleAction ownership guard", () => {
  it("rejects a category id the user does not own", async () => {
    category.count.mockResolvedValue(0); // referenced 1, found 0
    const result = await createRuleAction(setCategoryRule);
    expect(result).toEqual({ ok: false, error: "Category not found" });
    expect(rule.create).not.toHaveBeenCalled();
  });

  it("rejects an account id the user does not own", async () => {
    category.count.mockResolvedValue(1);
    account.count.mockResolvedValue(0);
    const result = await createRuleAction({
      conditions: [{ type: "account", accountId: "acc1" }],
      actions: setCategoryRule.actions,
    });
    expect(result).toEqual({ ok: false, error: "Account not found" });
  });

  it("assigns the next priority above the current highest", async () => {
    category.count.mockResolvedValue(1);
    rule.findFirst.mockResolvedValue({ priority: 4 } as never);
    const result = await createRuleAction(setCategoryRule);
    expect(result).toEqual({ ok: true });
    expect(rule.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ priority: 5, enabled: true }),
    });
  });

  it("starts priority at 0 for the first rule", async () => {
    category.count.mockResolvedValue(1);
    rule.findFirst.mockResolvedValue(null);
    await createRuleAction(setCategoryRule);
    expect(rule.create.mock.calls[0][0].data.priority).toBe(0);
  });
});

describe("updateRuleAction", () => {
  it("errors when the rule does not belong to the user", async () => {
    category.count.mockResolvedValue(1);
    rule.findFirst.mockResolvedValue(null);
    const result = await updateRuleAction("r1", setCategoryRule);
    expect(result).toEqual({ ok: false, error: "Rule not found" });
    expect(rule.update).not.toHaveBeenCalled();
  });
});

describe("setRuleEnabledAction", () => {
  it("errors when no owned rule matched", async () => {
    rule.updateMany.mockResolvedValue({ count: 0 } as never);
    const result = await setRuleEnabledAction("r1", false);
    expect(result).toEqual({ ok: false, error: "Rule not found" });
  });

  it("toggles an owned rule", async () => {
    rule.updateMany.mockResolvedValue({ count: 1 } as never);
    const result = await setRuleEnabledAction("r1", false);
    expect(result).toEqual({ ok: true });
    expect(rule.updateMany).toHaveBeenCalledWith({ where: { id: "r1", householdId: "h1" }, data: { enabled: false } });
  });
});

describe("reorderRulesAction", () => {
  it("rejects an order that omits a rule", async () => {
    rule.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }] as never);
    const result = await reorderRulesAction(["a"]);
    expect(result).toEqual({ ok: false, error: "Reorder must include every rule exactly once." });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects an order referencing an unknown rule", async () => {
    rule.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }] as never);
    const result = await reorderRulesAction(["a", "zzz"]);
    expect(result).toEqual({ ok: false, error: "Reorder must include every rule exactly once." });
  });

  it("writes priorities matching the supplied order", async () => {
    rule.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }] as never);
    const result = await reorderRulesAction(["b", "a"]);
    expect(result).toEqual({ ok: true });
    expect(rule.update).toHaveBeenNthCalledWith(1, { where: { id: "b" }, data: { priority: 0 } });
    expect(rule.update).toHaveBeenNthCalledWith(2, { where: { id: "a" }, data: { priority: 1 } });
  });
});

describe("undoRuleRunAction", () => {
  it("is blocked in demo mode", async () => {
    demoMode.value = true;
    expect(await undoRuleRunAction("run1")).toEqual({
      ok: false,
      error: "This is a read-only demo. Changes are disabled.",
    });
    expect(ruleRun.findFirst).not.toHaveBeenCalled();
  });

  it("refuses a run that belongs to somebody else", async () => {
    ruleRun.findFirst.mockResolvedValue(null as never);
    expect(await undoRuleRunAction("run1")).toEqual({ ok: false, error: "That run is no longer available." });
    // Scoped by userId, so another user's run simply doesn't come back.
    expect(ruleRun.findFirst).toHaveBeenCalledWith({
      where: { id: "run1", householdId: "h1" },
      include: { changes: true },
    });
  });

  it("refuses a run that was already undone", async () => {
    ruleRun.findFirst.mockResolvedValue({ id: "run1", undoneAt: new Date(), changes: [] } as never);
    expect(await undoRuleRunAction("run1")).toEqual({ ok: false, error: "That run was already undone." });
    expect(txn.update).not.toHaveBeenCalled();
  });
});
