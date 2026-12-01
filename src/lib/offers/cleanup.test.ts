import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: { cardOffer: { deleteMany: vi.fn() } } }));

import { prisma } from "@/lib/prisma";
import { cleanupExpiredOffers, OFFER_GRACE_DAYS } from "./cleanup";

const deleteMany = vi.mocked(prisma.cardOffer.deleteMany);

beforeEach(() => {
  vi.clearAllMocks();
  deleteMany.mockResolvedValue({ count: 3 } as never);
});

describe("cleanupExpiredOffers", () => {
  it("deletes only offers past the grace period", async () => {
    const count = await cleanupExpiredOffers({ householdId: "h1", now: new Date("2026-12-01T18:30:00Z") });
    expect(count).toBe(3);
    const cutoff = new Date(Date.UTC(2026, 11, 1) - OFFER_GRACE_DAYS * 86_400_000);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { householdId: "h1", expiresOn: { lt: cutoff } },
    });
  });

  it("spans every household when none is named", async () => {
    await cleanupExpiredOffers({ now: new Date("2026-12-01T00:00:00Z") });
    const where = deleteMany.mock.calls[0]?.[0]?.where as Record<string, unknown>;
    expect(where).not.toHaveProperty("householdId");
  });

  it("never touches offers with no expiry", async () => {
    await cleanupExpiredOffers({ householdId: "h1" });
    // `lt` on a null column matches nothing, so undated offers are safe.
    const where = deleteMany.mock.calls[0]?.[0]?.where as Record<string, unknown>;
    expect(where.expiresOn).toHaveProperty("lt");
  });
});
