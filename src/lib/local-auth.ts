import { compare, hash } from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { ensureHousehold, nameToEmail } from "@/lib/user-setup";

// Attempts per window before sign-in/sign-up is refused, counted per account
// name and address. The higher limit counts the name alone: addresses can be
// forged, and without it a guesser could dodge the first one forever.
const SIGNIN_MAX_ATTEMPTS = 10;
const SIGNIN_MAX_ATTEMPTS_ANY_IP = 60;
const SIGNIN_WINDOW_MS = 60_000;

/**
 * True while no account has a password yet, i.e. nobody has claimed this
 * instance. The sign-in page uses it to decide whether to offer sign-up at all;
 * authorizeLocalUser re-checks it, because the page is only the UI.
 */
export async function isOpenSignupAllowed(): Promise<boolean> {
  const founder = await prisma.user.findFirst({
    where: { passwordHash: { not: null } },
    select: { id: true },
  });
  return !founder;
}

export interface AuthorizedUser {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

/**
 * Verify (sign-in) or create (sign-up) a local user by name + password.
 * Returns the user on success, null on any failure - same contract as
 * Auth.js authorize().
 *
 * Sign-up is rejected when the name already belongs to an account with a
 * password, so an existing user can't be overwritten. A user row without a
 * password (e.g. created by an earlier version) is claimed by sign-up instead
 * of duplicated.
 */
export async function authorizeLocalUser(
  rawName: string,
  password: string,
  isSignup: boolean,
  ip = "unknown",
): Promise<AuthorizedUser | null> {
  const name = rawName.trim();
  if (!name) return null;

  const email = nameToEmail(name);

  // Auto-signin (AUTH_BYPASS) authenticates the local user without a password.
  // Bypass mode already lets any visitor in via /api/auth/auto-signin, so this
  // grants nothing the mode doesn't grant - and it stays scoped to that one name.
  const isBypassUser =
    process.env.AUTH_BYPASS === "true" &&
    name.toLowerCase() === (process.env.LOCAL_USER_NAME?.trim() || "local").toLowerCase();
  if (isBypassUser && !isSignup) {
    const user =
      (await prisma.user.findUnique({ where: { email } })) ??
      (await prisma.user.create({ data: { email, name } }));
    await ensureHousehold(user);
    return { id: user.id, email: user.email, name: user.name, image: user.image };
  }

  if (!password) return null;

  // Checked in this order so one address that is already blocked can't use up
  // the shared allowance and lock everyone else out of the account.
  if (
    !checkRateLimit(`signin:${email}:${ip}`, SIGNIN_MAX_ATTEMPTS, SIGNIN_WINDOW_MS).allowed ||
    !checkRateLimit(`signin:${email}`, SIGNIN_MAX_ATTEMPTS_ANY_IP, SIGNIN_WINDOW_MS).allowed
  ) {
    return null;
  }

  if (isSignup) {
    // Sign-up exists to create the founder, and nothing else. Once any account
    // has a password, membership is handed out by an admin from Settings, so an
    // open form would be a way around the permission model.
    if (!(await isOpenSignupAllowed())) return null;
    const existing = await prisma.user.findUnique({ where: { email }, select: { passwordHash: true } });
    if (existing?.passwordHash) return null;
    const passwordHash = await hash(password, 12);
    const user = existing
      ? await prisma.user.update({ where: { email }, data: { passwordHash, name } })
      : await prisma.user.create({ data: { email, name, passwordHash } });
    await ensureHousehold(user);
    return { id: user.id, email: user.email, name: user.name, image: user.image };
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user?.passwordHash) return null;
  if (!(await compare(password, user.passwordHash))) return null;
  // Earlier versions could leave the founder with no household. Only repair that
  // when none exists at all: otherwise membership is an admin's to give.
  if ((await prisma.household.count()) === 0) await ensureHousehold(user);
  return { id: user.id, email: user.email, name: user.name, image: user.image };
}
