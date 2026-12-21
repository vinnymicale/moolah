import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import type { TriggerContext } from "../types";
import { spendingSpike } from "./spending-spike";

vi.mock("@/lib/prisma", () => ({
  prisma: { transaction: { aggregate: vi.fn() } },
}));

const ctx = (over: Partial<TriggerContext> = {}): TriggerContext => ({
  userId: "u1", householdId: "h1", params: { percent: 50 }, todayISO: "2026-07-09",
  now: new Date("2026-07-09T12:00:00Z"), ...over,
});
beforeEach(() => vi.clearAllMocks());

describe("spending-spike", () => {
  it("fires when this week beats the 4-week average by the percent", async () => {
    // first call = this week (7d), second = prior 28d
    vi.mocked(prisma.transaction.aggregate)
      .mockResolvedValueOnce({ _sum: { amount: 300 } } as never)
      .mockResolvedValueOnce({ _sum: { amount: 400 } } as never); // avg/week = 100
    const events = await spendingSpike.evaluate(ctx());
    expect(events).toEqual([
      { dedupeKey: "spending-spike:2026-07-06",
        vars: { this_week: "$300.00", average: "$100.00", percent: "200" } },
    ]);
  });

  it("is silent when under the threshold", async () => {
    vi.mocked(prisma.transaction.aggregate)
      .mockResolvedValueOnce({ _sum: { amount: 110 } } as never)
      .mockResolvedValueOnce({ _sum: { amount: 400 } } as never); // avg = 100, +10% only
    expect(await spendingSpike.evaluate(ctx())).toEqual([]);
  });

  it("is silent with no prior history", async () => {
    vi.mocked(prisma.transaction.aggregate)
      .mockResolvedValueOnce({ _sum: { amount: 300 } } as never)
      .mockResolvedValueOnce({ _sum: { amount: null } } as never);
    expect(await spendingSpike.evaluate(ctx())).toEqual([]);
  });
});

it("spending-spike speaks up once a week, not every day it stays true", async () => {
  const keys = [];
  // Thursday, Sunday, then the next Monday.
  for (const todayISO of ["2026-07-09", "2026-07-12", "2026-07-13"]) {
    vi.mocked(prisma.transaction.aggregate)
      .mockResolvedValueOnce({ _sum: { amount: 300 } } as never)
      .mockResolvedValueOnce({ _sum: { amount: 400 } } as never);
    keys.push((await spendingSpike.evaluate(ctx({ todayISO })))[0].dedupeKey);
  }
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});
