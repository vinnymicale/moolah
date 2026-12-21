import type { JWT } from "next-auth/jwt";
import { prisma } from "@/lib/prisma";

/**
 * Stamp a new token with the account's session version, and check that version
 * on every later read. Returning null ends the session, so changing a password
 * or removing an account takes effect everywhere at once.
 */
export async function refreshToken(token: JWT, signedInAs?: { id?: string }): Promise<JWT | null> {
  const uid = signedInAs?.id ?? (token.uid as string | undefined);
  if (!uid) return null;
  const user = await prisma.user.findUnique({ where: { id: uid }, select: { sessionVersion: true } });
  if (!user) return null;
  if (signedInAs?.id) return { ...token, uid, sv: user.sessionVersion };
  // Tokens issued before versions existed count as version 0.
  return (token.sv ?? 0) === user.sessionVersion ? token : null;
}
