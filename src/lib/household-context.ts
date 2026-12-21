// Kept apart from household.ts, which needs a signed-in session: the background
// schedulers resolve a member's permissions with no request to read one from.

import { prisma } from "@/lib/prisma";
import {
  resolveCapabilities,
  type Capability,
  type HouseholdRoleName,
} from "@/lib/capabilities";

export interface HouseholdContext {
  /** Who is asking. Notification rows and channels belong to this user. */
  userId: string;
  /** The ledger to query. Everything financial is scoped to this id. */
  householdId: string;
  role: HouseholdRoleName;
  /** OWNER or ADMIN. Gates settings, credentials and membership. */
  isAdmin: boolean;
  /** Still on the password an admin gave them; nothing else is open until they pick one. */
  mustChangePassword: boolean;
  can(capability: Capability): boolean;
}

/**
 * Resolve the caller's household and effective capabilities. Returns null when
 * the user belongs to no household, which the caller decides how to handle -
 * a page redirects, an action throws.
 *
 * Capabilities are resolved per request rather than baked into the session
 * token, so an admin revoking access takes effect on the next page load
 * instead of whenever the JWT happens to expire.
 */
export async function getHouseholdContext(userId: string): Promise<HouseholdContext | null> {
  const membership = await prisma.householdMember.findUnique({
    where: { userId },
    select: {
      householdId: true,
      role: true,
      capabilities: true,
      deniedCapabilities: true,
      user: { select: { mustChangePassword: true } },
    },
  });
  if (!membership) return null;

  const role = membership.role as HouseholdRoleName;
  const caps = resolveCapabilities(role, membership.capabilities, membership.deniedCapabilities);
  return {
    userId,
    householdId: membership.householdId,
    role,
    mustChangePassword: membership.user.mustChangePassword,
    isAdmin: role === "OWNER" || role === "ADMIN",
    can: (capability) => caps.has(capability),
  };
}
