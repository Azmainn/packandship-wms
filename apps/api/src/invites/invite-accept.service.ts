import { Inject, Injectable, Logger } from "@nestjs/common";
import { recordAudit, schema as s, type Database, withBootstrapScope } from "@pns/db";
import { mfaRequired } from "@pns/domain";
import { serializeSignedCookie } from "better-call";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Auth } from "../auth/auth";
import type { PasswordPolicy } from "../auth/password-policy";
import { AUTH, PASSWORDS } from "../auth/tokens";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
import { invalidInvite, isRefusedByAuth } from "./invite-errors";
import { hashToken } from "./tokens";

/** What the person who got a link does with it, signed out (spec 0004 AC-1). */
@Injectable()
export class InviteAcceptService {
  readonly #log = new Logger("Invites");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(PASSWORDS) private readonly passwords: PasswordPolicy,
  ) {}

  /** The invite behind a token, or 410. Runs before any scope exists (`app.open_invite`). */
  async #open(token: string): Promise<{ inviteId: string; orgId: string }> {
    // On the app login with no scope: the function ignores RLS and returns only id and org.
    const found = await this.db.openInvite(hashToken(token));
    if (!found) throw invalidInvite();
    return found;
  }

  /** `POST /invites/preview`. */
  async preview(token: string): Promise<{ email: string; orgName: string; kind: string }> {
    const { inviteId, orgId } = await this.#open(token);
    return withBootstrapScope(this.db, orgId, async (tx) => {
      const [row] = await tx
        .select({ email: s.users.email, orgName: s.organizations.name, kind: s.invites.kind })
        .from(s.invites)
        .innerJoin(s.users, eq(s.users.id, s.invites.userId))
        .innerJoin(s.organizations, eq(s.organizations.id, s.invites.orgId))
        .where(eq(s.invites.id, inviteId));
      if (!row) throw invalidInvite();
      return row;
    });
  }

  /**
   * `POST /invites/accept` (AC-1): password check first (it may call out for up to 3
   * seconds, so no connection is held), then one transaction claims the invite and
   * stores the credential; the session is created after the commit.
   */
  async accept(
    token: string,
    password: string,
  ): Promise<{ userId: string; mfaSetupRequired: boolean; cookie: string | null }> {
    const { inviteId, orgId } = await this.#open(token);
    const problem = await this.passwords.check(password);
    if (problem) {
      throw new ApiError(422, "PASSWORD_REJECTED", "Choose a different password", {
        reason: problem,
      });
    }
    const ctx = await this.auth.$context;
    const passwordHash = await ctx.password.hash(password);

    const claimed = await withBootstrapScope(this.db, orgId, async (tx) => {
      // The user's row is locked before the invite, the same order a replacing
      // invite uses, so the two never interleave (or deadlock). A second accept of
      // the same invite waits here, then finds it accepted.
      const [user] = await tx
        .select({ role: s.users.role, status: s.users.status })
        .from(s.users)
        .where(
          eq(
            s.users.id,
            sql`(select user_id from ${s.invites} where ${s.invites.id} = ${inviteId})`,
          ),
        )
        .for("update");
      if (!user || user.status === "disabled" || user.status === "archived") throw invalidInvite();
      // The credential, through the one function that may write it (ADR 0005). It
      // checks the invite is open and in this org itself; a refusal (PA001) rolls
      // the transaction back and answers 410.
      const { rows: credential } = await tx.execute<{ two_factor_enabled: boolean }>(
        sql`select app.auth_set_credential(${inviteId}, ${passwordHash}) as two_factor_enabled`,
      );
      const [invite] = await tx
        .update(s.invites)
        .set({ acceptedAt: new Date() })
        .where(
          and(
            eq(s.invites.id, inviteId),
            isNull(s.invites.acceptedAt),
            isNull(s.invites.revokedAt),
            gt(s.invites.expiresAt, sql`now()`),
          ),
        )
        .returning({
          userId: s.invites.userId,
          kind: s.invites.kind,
          clientIds: s.invites.clientIds,
          warehouseIds: s.invites.warehouseIds,
        });
      // Thrown, not returned: the credential written above must roll back too.
      if (!invite) throw invalidInvite();
      const userId = invite.userId;
      const twoFactorEnabled = credential[0]?.two_factor_enabled === true;
      await tx.update(s.users).set({ status: "active" }).where(eq(s.users.id, userId));
      if (invite.kind === "invite") {
        const scopes = [
          ...invite.warehouseIds.map((warehouseId) => ({ warehouseId, clientId: null })),
          ...invite.clientIds.map((clientId) => ({ warehouseId: null, clientId })),
        ];
        if (scopes.length > 0) {
          await tx
            .insert(s.userScopes)
            .values(scopes.map((sc) => ({ ...sc, orgId, userId })))
            .onConflictDoNothing();
          await recordAudit(tx, {
            action: "user.scopes_changed",
            orgId,
            targetId: userId,
            changedFields: ["user_scopes"],
            details: {
              clientCount: invite.clientIds.length,
              warehouseCount: invite.warehouseIds.length,
              clientsAdded: invite.clientIds,
              warehousesAdded: invite.warehouseIds,
            },
          });
        }
      }
      await recordAudit(tx, {
        action: "invite.accepted",
        orgId,
        targetId: userId,
        changedFields: ["status"],
        details: { role: user.role },
      });
      return { userId, role: user.role, twoFactorEnabled };
    }).catch((e: unknown) => {
      if (isRefusedByAuth(e)) throw invalidInvite();
      throw e;
    });
    this.#log.log({ event: "invite.accepted", orgId, userId: claimed.userId });

    let cookie: string | null = null;
    // A link never stands in for the second factor: they sign in, with their code.
    if (claimed.twoFactorEnabled) {
      return { userId: claimed.userId, mfaSetupRequired: false, cookie };
    }
    try {
      const session = await ctx.internalAdapter.createSession(claimed.userId);
      const c = ctx.authCookies.sessionToken;
      cookie = await serializeSignedCookie(c.name, session.token, ctx.secret, {
        ...c.attributes,
        maxAge: ctx.sessionConfig.expiresIn,
      });
    } catch {
      // The account is ready; the person signs in normally.
      this.#log.warn({ event: "invite.session_failed", userId: claimed.userId });
    }
    return {
      userId: claimed.userId,
      mfaSetupRequired: mfaRequired(claimed.role),
      cookie,
    };
  }
}
