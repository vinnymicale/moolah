import { redirect } from "next/navigation";
import { getSession, requireUser } from "@/lib/session";
import { ForbiddenError } from "@/lib/forbidden";
import { getHouseholdContext, type HouseholdContext } from "@/lib/household-context";
import type { Capability } from "@/lib/capabilities";

// Re-exported so callers keep importing it from the household module, where
// the checks that throw it live.
export { ForbiddenError } from "@/lib/forbidden";
export { getHouseholdContext, type HouseholdContext } from "@/lib/household-context";

/**
 * The page-level entry point: a signed-in user with a household, or a redirect.
 * A user without a membership lands on /no-household rather than seeing an
 * empty ledger that looks like data loss.
 */
export async function requireHousehold(): Promise<HouseholdContext> {
  const { userId } = await requireUser();
  const ctx = await getHouseholdContext(userId);
  if (!ctx) redirect("/no-household");
  if (ctx.mustChangePassword) redirect("/change-password");
  return ctx;
}

export function checkCapability(ctx: HouseholdContext, capability: Capability): void {
  if (!ctx.can(capability)) {
    throw new ForbiddenError(`This account is not allowed to ${capability}.`);
  }
}

export function checkAdmin(ctx: HouseholdContext): void {
  if (!ctx.isAdmin) {
    throw new ForbiddenError("Only a household admin can do that.");
  }
}

/**
 * The server-action entry point: resolve the household and check a capability in
 * one call. Actions use this rather than requireHousehold + checkCapability so
 * there is no half-done version where the context was fetched and the check
 * forgotten.
 */
export async function requireCapability(capability: Capability): Promise<HouseholdContext> {
  const ctx = await requireHousehold();
  checkCapability(ctx, capability);
  return ctx;
}

/** As requireCapability, for the admin-only actions: settings, credentials, backups. */
export async function requireAdmin(): Promise<HouseholdContext> {
  const ctx = await requireHousehold();
  checkAdmin(ctx);
  return ctx;
}

/**
 * Page-level gate. A member who lacks a page's capability is sent to the
 * dashboard rather than shown a 403 - they should land somewhere useful, not at
 * a wall. Without VIEW_DASHBOARD either, they get the no-access screen.
 */
export async function requirePageCapability(capability: Capability): Promise<HouseholdContext> {
  const ctx = await requireHousehold();
  if (ctx.can(capability)) return ctx;
  redirect(capability === "VIEW_DASHBOARD" || !ctx.can("VIEW_DASHBOARD") ? "/no-access" : "/");
}

/** Page-level admin gate. Non-admins land on /no-access rather than a blank settings form. */
export async function requirePageAdmin(): Promise<HouseholdContext> {
  const ctx = await requireHousehold();
  if (!ctx.isAdmin) redirect("/no-access");
  return ctx;
}

/**
 * The route-handler entry point. Unlike requireHousehold, API routes must answer
 * with JSON rather than redirect, so this returns either the context or the
 * response to send back.
 */
export async function householdForRoute(capability?: Capability): Promise<
  { ctx: HouseholdContext; response?: undefined } | { ctx?: undefined; response: Response }
> {
  const session = await getSession();
  if (!session?.user?.id) {
    return { response: Response.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const ctx = await getHouseholdContext(session.user.id);
  if (!ctx) {
    return { response: Response.json({ error: "No household" }, { status: 403 }) };
  }
  if (ctx.mustChangePassword) {
    return { response: Response.json({ error: "Choose your own password first" }, { status: 403 }) };
  }
  // Membership alone only proves the caller belongs here. A route that writes or
  // hands out the whole ledger names the capability it needs, so a viewer can't
  // reach it just by being in the household.
  if (capability && !ctx.can(capability)) {
    return { response: Response.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { ctx };
}
