import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import type { TriggerContext } from "../types";
import { merchantFrequency } from "./merchant-frequency";

vi.mock("@/lib/prisma", () => ({
  prisma: { transaction: { groupBy: vi.fn() } },
}));

const ctx = (over: Partial<TriggerContext> = {}): TriggerContext => ({
  userId: "u1", householdId: "h1", params: { count: 4 }, todayISO: "2026-07-09",
  now: new Date("2026-07-09T12:00:00Z"), ...over,
});
beforeEach(() => vi.clearAllMocks());

describe("merchant-frequency-spike", () => {
  it("fires for a merchant hit at or above the count", async () => {
    vi.mocked(prisma.transaction.groupBy).mockResolvedValue([
      { description: "Uber", _count: { _all: 5 }, _sum: { amount: 74.5 } },
      { description: "Target", _count: { _all: 2 }, _sum: { amount: 40 } },
    ] as never);
    const events = await merchantFrequency.evaluate(ctx());
    expect(events).toEqual([
      { dedupeKey: "merchant-frequency-spike:uber:2026-07-06",
        vars: { merchant: "Uber", count: "5", total: "$74.50" } },
    ]);
  });

  it("is silent when no merchant reaches the count", async () => {
    vi.mocked(prisma.transaction.groupBy).mockResolvedValue([
      { description: "Target", _count: { _all: 2 }, _sum: { amount: 40 } },
    ] as never);
    expect(await merchantFrequency.evaluate(ctx())).toEqual([]);
  });
});

it("merchant-frequency-spike speaks up once a week per merchant", async () => {
  vi.mocked(prisma.transaction.groupBy).mockResolvedValue([
    { description: "Uber", _count: { _all: 5 }, _sum: { amount: 74.5 } },
  ] as never);
  const key = async (todayISO: string) => (await merchantFrequency.evaluate(ctx({ todayISO })))[0].dedupeKey;
  expect(await key("2026-07-12")).toBe(await key("2026-07-09"));
  expect(await key("2026-07-13")).not.toBe(await key("2026-07-09"));
});
