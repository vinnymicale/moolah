import { afterEach, beforeEach, expect, it } from "vitest";
import { authorizeLocalUser } from "./local-auth";
import { prisma } from "./prisma";
import { resetDb } from "@/test/db";

beforeEach(resetDb);
afterEach(() => {
  delete process.env.AUTH_BYPASS;
  delete process.env.LOCAL_USER_NAME;
});

const membership = (userId: string) =>
  prisma.householdMember.findUnique({
    where: { userId },
    include: { household: { include: { _count: { select: { categories: true } } } } },
  });

it("gives the first sign-up a household they own, with starter categories", async () => {
  const user = await authorizeLocalUser("Ada", "secret123", true);
  const m = await membership(user!.id);
  expect(m?.role).toBe("OWNER");
  expect(m?.household.ownerId).toBe(user!.id);
  expect(m?.household._count.categories).toBeGreaterThan(0);
});

it("gives the bypass user a household on first sign-in", async () => {
  process.env.AUTH_BYPASS = "true";
  process.env.LOCAL_USER_NAME = "Ada";
  const user = await authorizeLocalUser("Ada", "", false);
  expect((await membership(user!.id))?.role).toBe("OWNER");
});

it("repairs a founder left without a household by an earlier version", async () => {
  const user = await authorizeLocalUser("Ada", "secret123", true);
  await prisma.household.deleteMany();
  await authorizeLocalUser("Ada", "secret123", false);
  expect((await membership(user!.id))?.role).toBe("OWNER");
});
