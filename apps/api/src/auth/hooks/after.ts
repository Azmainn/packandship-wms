import { recordAudit, schema as s } from "@pns/db";
import { APIError } from "better-auth/api";
import { and, eq, isNull } from "drizzle-orm";
import type { AuthDeps } from "../auth";
import { createAuthAudit } from "./audit";
import {
  pendingTwoFactorUser,
  recall,
  TWO_FACTOR_STEPS,
  type AuthUserRef,
  type Hook,
} from "./context";

type Returned = { user?: Partial<AuthUserRef> & { email?: string; twoFactorEnabled?: boolean } };

/** Runs after each of Better Auth's own routes: the lockout count, the log and the audit. */
export function afterHook(deps: AuthDeps): Hook {
  const { db, lockout, background, log } = deps;
  const audit = createAuthAudit(deps);

  const signIn: Hook = async (ctx) => {
    const { returned } = ctx.context;
    const email = (ctx.body as { email?: unknown } | undefined)?.email;
    if (typeof email !== "string") return;
    if (returned instanceof APIError) {
      if (returned.statusCode !== 401) return;
      const { locked } = await lockout.recordFailure(email);
      log(locked ? "auth.locked" : "auth.sign_in_failed", { step: "password" });
      // Not awaited: the answer must not take longer for an email that has an account.
      background.add(
        audit("auth.sign_in_failed", { email }, { reason: "password", locked }, "system"),
      );
      return;
    }
    const user = (returned as Returned | undefined)?.user;
    // With two factor on, the password alone doesn't complete the sign in.
    if (!user?.id || user.twoFactorEnabled) return;
    await lockout.clear(email);
    log("auth.sign_in", { userId: user.id });
    if (user.orgId) await audit("auth.sign_in", { id: user.id, orgId: user.orgId }, {});
  };

  const twoFactorStep: Hook = async (ctx) => {
    const { returned } = ctx.context;
    if (returned instanceof APIError) {
      if (returned.statusCode !== 401) return;
      // A wrong code leaves the pending row in place, so the cookie still names the user.
      const email = (await pendingTwoFactorUser(ctx))?.email;
      if (!email) return;
      const { locked } = await lockout.recordFailure(email);
      log(locked ? "auth.locked" : "auth.sign_in_failed", { step: "two_factor" });
      await audit("auth.sign_in_failed", { email }, { reason: "code", locked }, "system");
      return;
    }
    const { enroll, signIn: isSignIn } = recall(ctx);
    if (enroll) return audit("user.two_factor_enabled", enroll, {});
    // On success Better Auth has already consumed the pending row, so take the
    // user from the response instead (AC-8: a good sign in clears the count).
    const user = (returned as Returned | undefined)?.user;
    if (!user?.email) return;
    await lockout.clear(user.email);
    log("auth.sign_in", { step: "two_factor", userId: user.id });
    // Not a signed in user checking a code.
    if (isSignIn) await audit("auth.sign_in", { email: user.email }, {});
  };

  /** Audited, because someone with a stolen session and password would do these (spec 0006). */
  const changed =
    (
      action:
        "user.password_changed" | "user.two_factor_disabled" | "user.backup_codes_regenerated",
    ): Hook =>
    async (ctx) => {
      const { changer } = recall(ctx);
      if (changer && !(ctx.context.returned instanceof APIError)) await audit(action, changer, {});
    };

  /**
   * After a completed password reset no older link may set the password again: the
   * user's other reset tokens and half done sign ins go, and an open recovery link
   * is revoked.
   */
  async function endOtherLinks(user: AuthUserRef): Promise<void> {
    await db.authDb.delete(s.authVerification).where(eq(s.authVerification.value, user.id));
    await db.withScope({ orgId: user.orgId, clientIds: "all", userId: null }, async (tx) => {
      const revoked = await tx
        .update(s.invites)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(s.invites.userId, user.id),
            eq(s.invites.kind, "recovery"),
            isNull(s.invites.acceptedAt),
            isNull(s.invites.revokedAt),
          ),
        )
        .returning({ id: s.invites.id });
      for (const { id } of revoked) {
        await recordAudit(tx, { action: "invite.revoked", orgId: user.orgId, targetId: id });
      }
    });
  }

  const resetPassword: Hook = async (ctx) => {
    const { resetUserId } = recall(ctx);
    if (!resetUserId || ctx.context.returned instanceof APIError) return;
    try {
      const [user] = await db.authDb
        .select({ id: s.authUser.id, orgId: s.authUser.orgId })
        .from(s.authUser)
        .where(eq(s.authUser.id, resetUserId));
      if (!user) return;
      await audit("user.password_reset", user, {}, "system");
      await endOtherLinks(user);
    } catch {
      // The password is already changed; the older links run out by themselves.
      log("auth.reset_cleanup_failed", { userId: resetUserId });
    }
  };

  const byPath = new Map<string, Hook>([
    ["/sign-in/email", signIn],
    ...TWO_FACTOR_STEPS.map((path) => [path, twoFactorStep] as const),
    ["/change-password", changed("user.password_changed")],
    ["/two-factor/generate-backup-codes", changed("user.backup_codes_regenerated")],
    ["/two-factor/disable", changed("user.two_factor_disabled")],
    ["/reset-password", resetPassword],
  ]);

  return async (ctx) => {
    await byPath.get(ctx.path)?.(ctx);
  };
}
