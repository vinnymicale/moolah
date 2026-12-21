import { prisma } from "@/lib/prisma";
import { DEFAULT_CATEGORIES } from "./default-categories";

/** Converts a display name to a stable local email used as the Auth.js identity. */
export function nameToEmail(name: string): string {
  return `${name.trim().toLowerCase().replace(/\s+/g, ".")}@moolah.local`;
}

/**
 * Give a user a household of their own, with the starter categories, unless
 * they already belong to one. Every row of financial data hangs off a
 * household, so an account without one can sign in but not use the app.
 */
export async function ensureHousehold(user: { id: string; name: string | null }): Promise<string> {
  const existing = await prisma.householdMember.findUnique({
    where: { userId: user.id },
    select: { householdId: true },
  });
  if (existing) return existing.householdId;

  const household = await prisma.household.create({
    data: {
      name: user.name ? `${user.name}'s household` : "My household",
      ownerId: user.id,
      members: { create: { userId: user.id, role: "OWNER" } },
      categories: { create: DEFAULT_CATEGORIES.map((c) => ({ ...c, isSystem: true })) },
    },
    select: { id: true },
  });
  return household.id;
}
