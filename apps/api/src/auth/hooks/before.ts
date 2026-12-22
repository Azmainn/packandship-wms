import { createHmac } from "node:crypto";
import { schema as s } from "@pns/db";
import { mfaRequired } from "@pns/domain";
import { APIError, getSessionFromCtx } from "better-auth/api";
import { eq } from "drizzle-orm";
import type { AuthDeps } from "../auth";
import { takeRateLimit } from "../ip-limit";
import { sessionOverLimit } from "../session-policy";
import {
  pendingTwoFactorUser,
  idsOf,
  remember,
  TWO_FACTOR_STEPS,
  type AuthUserRef,
  type Hook,
  type HookContext,
} from "./context";
import { loadUser } from "./users";

/** How long a used code is remembered: longer than Better Auth accepts it (one step either side). */
const USED_CODE_MS = 120_000;

// Routes that work without a session (or end one). Every other allowed route acts
// on an existing session, so it gets the session guard's checks too.
const NO_SESSION_PATHS = new Set([
  "/sign-in/email",
  "/sign-out",
  "/request-password-reset",
  "/reset-password",
]);
// What a role that needs two factor may do before setting it up (AC-5).
const BEFORE_MFA_PATHS = new Set(["/get-session", "/two-factor/enable", "/two-factor/verify-totp"]);

const tooManyAttempts = () =>
  new APIError("TOO_MANY_REQUESTS", {
    code: "TOO_MANY_ATTEMPTS",
    message: "Too many attempts. Try again in 15 minutes.",
  });

type SessionUser = AuthUserRef & { twoFactorEnabled?: boolean | null };

const signedIn = async (ctx: HookContext): Promise<SessionUser | undefined> =>
  (await getSessionFromCtx(ctx))?.user as unknown as SessionUser | undefined;

const bodyOf = (ctx: HookContext) => (ctx.body ?? {}) as Record<string, unknown>;

/** Runs before each of Better Auth's own routes: our rules, by path (spec 0004). */
export function beforeHook({ db, settings, lockout, passwords }: AuthDeps): Hook {
  /**
   * The session guard's rules for Better Auth's own signed in routes: an inactive
   * user's sessions all end, a session past its role's limit ends, and a required
   * role without two factor may only set it up.
   */
  async function checkExistingSession(ctx: HookContext): Promise<void> {
    const found = await getSessionFromCtx(ctx);
    if (!found) return; // signed out, or the two factor sign in step: nothing to check
    const user = found.user as unknown as SessionUser;
    const row = await loadUser(db, user.id, user.orgId);
    if (!row || row.orgId !== user.orgId || row.status !== "active") {
      await db.authDb.delete(s.authSession).where(eq(s.authSession.userId, user.id));
      throw new APIError("UNAUTHORIZED", {
        code: "UNAUTHENTICATED",
        message: "Sign in to continue",
      });
    }
    if (sessionOverLimit(row.role, new Date(found.session.createdAt))) {
      await db.authDb.delete(s.authSession).where(eq(s.authSession.id, found.session.id));
      throw new APIError("UNAUTHORIZED", {
        code: "SESSION_EXPIRED",
        message: "Your session has ended. Sign in again.",
      });
    }
    if (mfaRequired(row.role) && !user.twoFactorEnabled && !BEFORE_MFA_PATHS.has(ctx.path)) {
      throw new APIError("FORBIDDEN", {
        code: "MFA_ENROLLMENT_REQUIRED",
        message: "Set up two factor sign in first",
      });
    }
  }

  /**
   * Takes a two factor code for a user, before it is checked. False when it was
   * already tried in the last two minutes: one database insert decides, so of two
   * requests with the same code only one can win. Only a keyed hash is stored.
   */
  function takeCode(userId: string, code: string): Promise<boolean> {
    const used = createHmac("sha256", settings.secret).update(`code:${userId}:${code}`);
    return takeRateLimit(db.authDb, `pns-code:${used.digest("hex")}`, 1, USED_CODE_MS);
  }

  /** The breach list check. Better Auth checks the length itself. */
  async function checkPassword(value: unknown): Promise<void> {
    const reason = typeof value === "string" ? await passwords.check(value) : null;
    if (!reason) return;
    throw new APIError("UNPROCESSABLE_ENTITY", {
      code: "PASSWORD_REJECTED",
      message: "Choose a different password",
      details: { reason },
    });
  }

  const signIn: Hook = async (ctx) => {
    const { email } = bodyOf(ctx);
    if (typeof email === "string" && (await lockout.isLocked(email))) throw tooManyAttempts();
  };

  const twoFactorStep: Hook = async (ctx) => {
    const body = bodyOf(ctx);
    // Only the sign in step has a pending cookie; enrollment (signed in) has none.
    const waiting = await pendingTwoFactorUser(ctx);
    if (waiting && (await lockout.isLocked(waiting.email))) throw tooManyAttempts();
    const me = waiting ? undefined : await signedIn(ctx);
    if (waiting) remember(ctx, { signIn: true });
    else if (me && !me.twoFactorEnabled) remember(ctx, { enroll: idsOf(me) });

    const userId = waiting?.id ?? me?.id;
    const code = typeof body.code === "string" ? body.code : "";
    if (userId && !(await takeCode(userId, code))) {
      // Not a 401: a repeat is no new guess, so the lockout doesn't count it.
      throw new APIError("CONFLICT", {
        code: "CODE_ALREADY_TRIED",
        message: "This code was already tried. Use a new one.",
      });
    }
    return { context: { body: { ...body, trustDevice: false } } };
  };

  // Only a caller who could change the password gets the breach check, so neither route
  // can be used as a free Pwned Passwords oracle. Better Auth answers the others with its
  // own error.
  const resetPassword: Hook = async (ctx) => {
    const body = bodyOf(ctx);
    const query = (ctx.query ?? {}) as Record<string, unknown>;
    const token = typeof body.token === "string" ? body.token : query.token;
    if (typeof token !== "string" || !token) return;
    const row = await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`);
    if (!row || new Date(row.expiresAt).getTime() <= Date.now()) return;
    remember(ctx, { resetUserId: row.value });
    await checkPassword(body.newPassword);
  };

  const changePassword: Hook = async (ctx) => {
    const me = await signedIn(ctx);
    if (!me) return;
    remember(ctx, { changer: idsOf(me) });
    const body = bodyOf(ctx);
    await checkPassword(body.newPassword);
    // A password change always ends the user's other sessions (AC-10).
    return { context: { body: { ...body, revokeOtherSessions: true } } };
  };

  const enableTwoFactor: Hook = async (ctx) => {
    if ((await signedIn(ctx))?.twoFactorEnabled) {
      // Re-enrolling would swap the secret without proof of the current one.
      throw new APIError("CONFLICT", {
        code: "TWO_FACTOR_ALREADY_ENABLED",
        message: "Two factor is already on",
      });
    }
  };

  const newBackupCodes: Hook = async (ctx) => {
    const me = await signedIn(ctx);
    if (me) remember(ctx, { changer: idsOf(me) });
  };

  const disableTwoFactor: Hook = async (ctx) => {
    const me = await signedIn(ctx);
    if (!me) return; // Better Auth answers 401
    remember(ctx, { changer: idsOf(me) });
    const row = await loadUser(db, me.id, me.orgId);
    if (!row || mfaRequired(row.role)) {
      throw new APIError("FORBIDDEN", {
        code: "MFA_REQUIRED_FOR_ROLE",
        message: "Your role requires two factor sign in",
      });
    }
  };

  const byPath = new Map<string, Hook>([
    ["/sign-in/email", signIn],
    ...TWO_FACTOR_STEPS.map((path) => [path, twoFactorStep] as const),
    ["/reset-password", resetPassword],
    ["/change-password", changePassword],
    ["/two-factor/enable", enableTwoFactor],
    ["/two-factor/generate-backup-codes", newBackupCodes],
    ["/two-factor/disable", disableTwoFactor],
  ]);

  return async (ctx) => {
    // Browser requests only: the session guard calls getSession itself, server side,
    // and makes the same checks with its own error codes.
    if (ctx.request && !NO_SESSION_PATHS.has(ctx.path)) await checkExistingSession(ctx);
    return byPath.get(ctx.path)?.(ctx);
  };
}
