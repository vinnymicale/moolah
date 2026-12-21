// Action-layer tests for recurring.ts. These cover the demo-mode short-circuit,
// ownership checks, the delete-with-occurrences branch, and the suggestion-key
// parsing + in-memory normalized matching in linkSuggestionToRuleAction - by
// stubbing prisma, session, and cache.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/household", () => ({ requireCapability: vi.fn() }));

const demoMode = { value: false };
vi.mock("@/lib/demo-guard", () => ({ isDemoMode: () => demoMode.value }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    recurringRule: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    recurringRuleVersion: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    $transaction: vi.fn((ops: unknown[]) => Promise.all(ops)),
    transaction: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

import {
  createRecurringAction,
  updateRecurringAction,
  deleteRecurringAction,
  linkSuggestionToRuleAction,
  linkTransactionToRuleAction,
  getTransactionLinkOptionsAction,
} from "./recurring";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";

const householdMock = vi.mocked(requireCapability);
const rule = vi.mocked(prisma.recurringRule);
const version = vi.mocked(prisma.recurringRuleVersion);
const txn = vi.mocked(prisma.transaction);

const validInput = {
  type: "EXPENSE" as const,
  amount: 50,
  description: "Gym",
  frequency: "MONTHLY" as const,
  startDate: "2026-01-01",
};

beforeEach(() => {
  vi.clearAllMocks();
  demoMode.value = false;
  householdMock.mockResolvedValue({ userId: "u1", householdId: "h1" } as Awaited<ReturnType<typeof requireCapability>>);
});

describe("demo-mode guard", () => {
  beforeEach(() => {
    demoMode.value = true;
  });

  it("createRecurringAction is a no-op success in demo mode", async () => {
    expect(await createRecurringAction(validInput)).toEqual({ ok: true });
    expect(householdMock).not.toHaveBeenCalled();
    expect(rule.create).not.toHaveBeenCalled();
  });

  it("deleteRecurringAction is a no-op success in demo mode", async () => {
    expect(await deleteRecurringAction("r1")).toEqual({ ok: true });
    expect(rule.delete).not.toHaveBeenCalled();
  });
});

describe("createRecurringAction", () => {
  it("creates a rule with empty optional fields normalized to null", async () => {
    const result = await createRecurringAction(validInput);
    expect(result).toEqual({ ok: true });
    expect(rule.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        householdId: "h1",
        versions: {
          create: [
            expect.objectContaining({
              accountId: null,
              categoryId: null,
              note: null,
              endDate: null,
              interval: 1,
            }),
          ],
        },
      }),
    });
  });

  it("rejects a non-positive amount", async () => {
    const result = await createRecurringAction({ ...validInput, amount: 0 });
    expect(result.ok).toBe(false);
    expect(rule.create).not.toHaveBeenCalled();
  });

  it("rejects a weekday out of range", async () => {
    const result = await createRecurringAction({ ...validInput, weekday: 9 });
    expect(result.ok).toBe(false);
    expect(rule.create).not.toHaveBeenCalled();
  });
});

describe("updateRecurringAction", () => {
  // A rent rule that has only ever been $1500, running since January.
  const existing = {
    id: "r1",
    description: "Rent",
    versions: [{
      id: "v1",
      effectiveFrom: new Date("2026-01-01T00:00:00Z"),
      type: "EXPENSE",
      amount: 1500,
      note: null,
      accountId: null,
      categoryId: null,
      frequency: "MONTHLY",
      interval: 1,
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: null,
      dayOfMonth: 1,
      weekday: null,
    }],
  };
  const raised = {
    type: "EXPENSE" as const,
    amount: 1700,
    description: "Rent",
    frequency: "MONTHLY" as const,
    startDate: "2026-01-01",
    dayOfMonth: 1,
  };

  beforeEach(() => {
    rule.findFirst.mockResolvedValue(existing as never);
  });

  it("adds a version at the effective date and leaves the old one alone", async () => {
    expect(await updateRecurringAction("r1", raised, { mode: "forward", effectiveFrom: "2026-10-01" }))
      .toEqual({ ok: true });

    expect(version.update).not.toHaveBeenCalled();
    expect(version.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ruleId: "r1",
        amount: 1700,
        effectiveFrom: new Date("2026-10-01T00:00:00Z"),
        // The series start belongs to the rule, not to the edit.
        startDate: new Date("2026-01-01T00:00:00Z"),
      }),
    });
  });

  it("rewrites the existing version when correcting the rule everywhere", async () => {
    expect(await updateRecurringAction("r1", raised, { mode: "correct" })).toEqual({ ok: true });

    expect(version.create).not.toHaveBeenCalled();
    expect(version.update).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: expect.objectContaining({ amount: 1700, startDate: new Date("2026-01-01T00:00:00Z") }),
    });
  });

  it("refuses an effective date before the series began", async () => {
    expect(await updateRecurringAction("r1", raised, { mode: "forward", effectiveFrom: "2025-06-01" }))
      .toEqual({ ok: false, error: "That date is before this rule started." });
    expect(version.create).not.toHaveBeenCalled();
  });

  it("refuses a second change on a date that already has one", async () => {
    expect(await updateRecurringAction("r1", raised, { mode: "forward", effectiveFrom: "2026-01-01" }))
      .toEqual({ ok: false, error: "A change already takes effect on that date." });
    expect(version.create).not.toHaveBeenCalled();
  });

  it("errors when the rule is not the user's", async () => {
    rule.findFirst.mockResolvedValue(null);
    expect(await updateRecurringAction("r1", raised, { mode: "correct" }))
      .toEqual({ ok: false, error: "Recurring rule not found" });
  });
});

describe("deleteRecurringAction", () => {
  beforeEach(() => {
    rule.findFirst.mockResolvedValue({ id: "r1" } as never);
  });

  it("deletes the rule but keeps its occurrences by default", async () => {
    const result = await deleteRecurringAction("r1");
    expect(result).toEqual({ ok: true });
    expect(txn.deleteMany).not.toHaveBeenCalled();
    expect(rule.delete).toHaveBeenCalledWith({ where: { id: "r1" } });
  });

  it("deletes the occurrences when asked", async () => {
    await deleteRecurringAction("r1", true);
    expect(txn.updateMany).toHaveBeenCalledWith({
      where: { householdId: "h1", recurringRuleId: "r1", deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    });
    expect(rule.delete).toHaveBeenCalled();
  });

  it("errors when the rule does not belong to the user", async () => {
    rule.findFirst.mockResolvedValue(null);
    const result = await deleteRecurringAction("r1");
    expect(result).toEqual({ ok: false, error: "Recurring rule not found" });
    expect(rule.delete).not.toHaveBeenCalled();
  });
});

describe("linkSuggestionToRuleAction", () => {
  beforeEach(() => {
    rule.findFirst.mockResolvedValue({ id: "r1" } as never);
  });

  it("links transactions whose normalized description matches the key", async () => {
    // normalizeDescription drops tokens with digits and short noise, so
    // "NETFLIX 4085" and "Netflix" both normalize to "netflix"; "NETFLIX.COM"
    // normalizes to "netflix com" and does not match the bare "netflix" key.
    txn.findMany.mockResolvedValue([
      { id: "t1", description: "NETFLIX 4085" },
      { id: "t2", description: "Netflix" },
      { id: "t3", description: "NETFLIX.COM" },
      { id: "t4", description: "Spotify" },
    ] as never);
    const result = await linkSuggestionToRuleAction("r1", "EXPENSE|netflix");
    expect(result).toEqual({ ok: true });
    expect(txn.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["t1", "t2"] }, householdId: "h1" },
      data: { recurringRuleId: "r1" },
    });
  });

  it("skips the update when nothing matches", async () => {
    txn.findMany.mockResolvedValue([{ id: "t3", description: "Spotify" }] as never);
    const result = await linkSuggestionToRuleAction("r1", "EXPENSE|netflix");
    expect(result).toEqual({ ok: true });
    expect(txn.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a key with no pipe separator", async () => {
    const result = await linkSuggestionToRuleAction("r1", "EXPENSE-no-pipe");
    expect(result).toEqual({ ok: false, error: "Invalid suggestion" });
    expect(txn.findMany).not.toHaveBeenCalled();
  });

  it("rejects a key with an unknown type", async () => {
    const result = await linkSuggestionToRuleAction("r1", "TRANSFER|rent");
    expect(result).toEqual({ ok: false, error: "Invalid suggestion" });
  });

  it("rejects a key with an empty normalized description", async () => {
    const result = await linkSuggestionToRuleAction("r1", "EXPENSE|");
    expect(result).toEqual({ ok: false, error: "Invalid suggestion" });
  });

  it("errors when the rule does not belong to the user", async () => {
    rule.findFirst.mockResolvedValue(null);
    const result = await linkSuggestionToRuleAction("r1", "EXPENSE|netflix");
    expect(result).toEqual({ ok: false, error: "Recurring rule not found" });
  });
});

describe("linkTransactionToRuleAction", () => {
  beforeEach(() => {
    txn.findFirst.mockResolvedValue({ id: "t1", type: "EXPENSE", description: "Netflix" } as never);
    rule.findFirst.mockResolvedValue({ id: "r1", type: "EXPENSE" } as never);
  });

  it("links the single transaction to the rule", async () => {
    const result = await linkTransactionToRuleAction("t1", "r1");
    expect(result).toEqual({ ok: true });
    expect(txn.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { recurringRuleId: "r1" },
    });
    expect(txn.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { recurringRuleId: expect.anything() } }));
  });

  it("unlinks when the rule id is null", async () => {
    const result = await linkTransactionToRuleAction("t1", null);
    expect(result).toEqual({ ok: true });
    expect(txn.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { recurringRuleId: null },
    });
    expect(rule.findFirst).not.toHaveBeenCalled();
  });

  it("ignores alsoMatching when unlinking", async () => {
    await linkTransactionToRuleAction("t1", null, true);
    expect(txn.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { recurringRuleId: expect.anything() } }));
  });

  it("sweeps other unlinked transactions when alsoMatching is set", async () => {
    // "NETFLIX 4085" normalizes to "netflix" and matches; "Spotify" does not.
    // t1 is the target itself and is excluded from the sweep.
    txn.findMany.mockResolvedValue([
      { id: "t1", description: "Netflix" },
      { id: "t2", description: "NETFLIX 4085" },
      { id: "t3", description: "Spotify" },
    ] as never);

    await linkTransactionToRuleAction("t1", "r1", true);

    expect(txn.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["t2"] }, householdId: "h1" },
      data: { recurringRuleId: "r1" },
    });
  });

  it("sweeps nothing when the target description normalizes to empty", async () => {
    // "POS Debit" is all noise tokens, so it normalizes to "" - which must not
    // match the other all-noise descriptions.
    txn.findFirst.mockResolvedValue({ id: "t1", type: "EXPENSE", description: "POS Debit" } as never);
    txn.findMany.mockResolvedValue([
      { id: "t1", description: "POS Debit" },
      { id: "t2", description: "Bill Pay" },
      { id: "t3", description: "ACH Payment 1234" },
    ] as never);

    const result = await linkTransactionToRuleAction("t1", "r1", true);

    expect(result).toEqual({ ok: true });
    expect(txn.update).toHaveBeenCalledWith({ where: { id: "t1" }, data: { recurringRuleId: "r1" } });
    expect(txn.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { recurringRuleId: expect.anything() } }));
  });

  it("errors when the transaction does not belong to the user", async () => {
    txn.findFirst.mockResolvedValue(null);
    const result = await linkTransactionToRuleAction("t1", "r1");
    expect(result).toEqual({ ok: false, error: "Transaction not found" });
    expect(txn.update).not.toHaveBeenCalled();
  });

  it("errors when the rule does not belong to the user", async () => {
    rule.findFirst.mockResolvedValue(null);
    const result = await linkTransactionToRuleAction("t1", "r1");
    expect(result).toEqual({ ok: false, error: "Recurring rule not found" });
    expect(txn.update).not.toHaveBeenCalled();
  });

  it("is a no-op success in demo mode", async () => {
    demoMode.value = true;
    expect(await linkTransactionToRuleAction("t1", "r1")).toEqual({ ok: true });
    expect(householdMock).not.toHaveBeenCalled();
    expect(txn.update).not.toHaveBeenCalled();
  });
});

describe("getTransactionLinkOptionsAction", () => {
  beforeEach(() => {
    txn.findFirst.mockResolvedValue({ id: "t1", type: "EXPENSE", description: "Netflix" } as never);
    rule.findMany.mockResolvedValue([
      { id: "r1", description: "Streaming", versions: [{ effectiveFrom: new Date("2026-01-01T00:00:00Z"), type: "EXPENSE", frequency: "MONTHLY", interval: 1, startDate: new Date("2026-01-01T00:00:00Z"), endDate: null, dayOfMonth: 1, weekday: null, amount: 10, categoryId: null, accountId: null, note: null }] },
    ] as never);
    txn.findMany.mockResolvedValue([] as never);
  });

  it("returns only same-type non-archived rules", async () => {
    const result = await getTransactionLinkOptionsAction("t1");
    expect(result).toEqual({
      ok: true,
      rules: [{ id: "r1", description: "Streaming", frequency: "MONTHLY", interval: 1 }],
      matchCount: 0,
      linked: null,
    });
    expect(rule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { householdId: "h1", archived: false, versions: { some: { type: "EXPENSE" } } },
      }),
    );
  });

  it("counts other unlinked transactions with the same normalized description", async () => {
    // t1 is the target and must not count itself; "Spotify" does not match.
    txn.findMany.mockResolvedValue([
      { id: "t1", description: "Netflix" },
      { id: "t2", description: "NETFLIX 4085" },
      { id: "t3", description: "Spotify" },
    ] as never);
    const result = await getTransactionLinkOptionsAction("t1");
    expect(result).toMatchObject({ ok: true, matchCount: 1 });
    expect(txn.findMany).toHaveBeenCalledWith({
      where: { householdId: "h1", deletedAt: null, type: "EXPENSE", recurringRuleId: null },
      select: { id: true, description: true },
    });
  });

  it("counts nothing when the target description normalizes to empty", async () => {
    txn.findFirst.mockResolvedValue({ id: "t1", type: "EXPENSE", description: "POS Debit" } as never);
    txn.findMany.mockResolvedValue([
      { id: "t1", description: "POS Debit" },
      { id: "t2", description: "Bill Pay" },
      { id: "t3", description: "ACH Payment 1234" },
    ] as never);
    const result = await getTransactionLinkOptionsAction("t1");
    expect(result).toMatchObject({ ok: true, matchCount: 0 });
  });

  it("returns the linked rule from the pickable list without a second query", async () => {
    txn.findFirst.mockResolvedValue({ id: "t1", type: "EXPENSE", description: "Netflix", recurringRuleId: "r1" } as never);
    const result = await getTransactionLinkOptionsAction("t1");
    expect(result).toMatchObject({
      ok: true,
      linked: { id: "r1", description: "Streaming", frequency: "MONTHLY", interval: 1 },
    });
    expect(rule.findFirst).not.toHaveBeenCalled();
  });

  it("looks up the linked rule when it is archived and thus not pickable", async () => {
    txn.findFirst.mockResolvedValue({ id: "t1", type: "EXPENSE", description: "Netflix", recurringRuleId: "old" } as never);
    rule.findFirst.mockResolvedValue({ id: "old", description: "Retired gym", versions: [{ effectiveFrom: new Date("2026-01-01T00:00:00Z"), type: "EXPENSE", frequency: "MONTHLY", interval: 1, startDate: new Date("2026-01-01T00:00:00Z"), endDate: null, dayOfMonth: 1, weekday: null, amount: 10, categoryId: null, accountId: null, note: null }] } as never);
    const result = await getTransactionLinkOptionsAction("t1");
    expect(result).toMatchObject({ ok: true, linked: { id: "old", description: "Retired gym" } });
  });

  it("errors when the transaction does not belong to the user", async () => {
    txn.findFirst.mockResolvedValue(null);
    expect(await getTransactionLinkOptionsAction("t1")).toEqual({
      ok: false,
      error: "Transaction not found",
    });
  });

  it("returns empty options in demo mode", async () => {
    demoMode.value = true;
    expect(await getTransactionLinkOptionsAction("t1")).toEqual({
      ok: true,
      rules: [],
      matchCount: 0,
      linked: null,
    });
    expect(householdMock).not.toHaveBeenCalled();
  });
});
