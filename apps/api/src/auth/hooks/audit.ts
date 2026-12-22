import { recordAudit, schema as s } from "@pns/db";
import type { AuditAction, AuditDetails } from "@pns/shared";
import { eq } from "drizzle-orm";
import type { AuthDeps } from "../auth";
import type { AuthUserRef } from "./context";

/**
 * Security events into the audit log (spec 0006 AC-4, AC-5): user id and org only,
 * never the email. Better Auth commits its own write first, so this is its own short
 * transaction. A failure is logged and never changes Better Auth's answer.
 */
export function createAuthAudit({ db, log }: Pick<AuthDeps, "db" | "log">) {
  /** An email nobody has writes no row: there is no org, and the email is personal data. */
  async function userByEmail(email: string): Promise<AuthUserRef | undefined> {
    const [row] = await db.authDb
      .select({ id: s.authUser.id, orgId: s.authUser.orgId })
      .from(s.authUser)
      .where(eq(s.authUser.email, email.trim().toLowerCase()));
    return row;
  }

  /** `by` "user": done by the signed in user. "system": nobody has proved who they are. */
  return async function audit<A extends AuditAction>(
    action: A,
    who: AuthUserRef | { email: string },
    details: AuditDetails<A>,
    by: "user" | "system" = "user",
  ): Promise<void> {
    try {
      const user = "email" in who ? await userByEmail(who.email) : who;
      if (!user) return;
      await db.withScope(
        { orgId: user.orgId, clientIds: "all", userId: by === "user" ? user.id : null },
        (tx) => recordAudit(tx, { action, orgId: user.orgId, targetId: user.id, details }),
      );
    } catch (e) {
      log("audit.write_failed", { action, error: e instanceof Error ? e.name : "unknown" });
    }
  };
}
