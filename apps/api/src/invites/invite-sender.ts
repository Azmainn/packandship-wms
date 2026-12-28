import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { recordAudit, schema as s, type Database, type TenantScope, type Tx } from "@pns/db";
import { EmailSendError, type Mailer } from "@pns/integrations-email";
import { setTimeout as sleep } from "node:timers/promises";
import { and, count, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { takeRateLimit } from "../auth/ip-limit";
import type { Lockout } from "../auth/lockout";
import type { RequestAuth } from "../auth/request-auth";
import { LOCKOUT, MAILER } from "../auth/tokens";
import { BackgroundWork } from "../common/background";
import { ApiError } from "../common/errors";
import type { ApiEnv } from "../config/env";
import { DATABASE } from "../infra.module";
import {
  clientArchived,
  emailFailed,
  isNewEmailRace,
  isOpenInviteElsewhere,
  isRefusedByAuth,
  notAllowed,
  pgError,
  tooManyInvites,
} from "./invite-errors";
import { auditClientId, type InviteInput } from "./invite-rules";
import { hashToken, INVITE_TTL_MS, newToken } from "./tokens";

/** Invite mails one address can get per hour from one client, or from the staff. */
const MAILS_PER_ADDRESS = 5;
/** Invites one client user can send per hour. Staff have no such limit. */
const CLIENT_INVITES_PER_HOUR = 30;
/** Links that still work, for all of a client user's clients together. */
const CLIENT_OPEN_INVITES = 50;

/**
 * How long a client user's invite that creates nothing takes to answer, in ms (spec 0010
 * AC-4). An account and another client's open invite cost different database work; both
 * take less than this, so both answers come at the same time.
 */
export const NOTHING_CREATED_MS = 250;

/** Who sends an invite: a signed in user, or the terminal (first admin, recovery). */
export interface Inviter {
  userId: string | null;
  scope: TenantScope;
}

/**
 * Writes invites and recovery links and mails them (spec 0004). Every write runs in the
 * sender's tenant scope. Who may send which invite is checked before, in `InviteService`.
 */
@Injectable()
export class InviteSender {
  readonly #log = new Logger("Invites");
  readonly #webOrigin: string;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(LOCKOUT) private readonly lockout: Lockout,
    @Inject(BackgroundWork) private readonly background: BackgroundWork,
    @Inject(ConfigService) config: ConfigService<ApiEnv, true>,
  ) {
    this.#webOrigin = new URL(config.get("WEB_ORIGIN", { infer: true })).origin;
  }

  /**
   * Counts one invite mail, against the sender (client users) and against the address.
   * Each org's staff and each invited client has its own count per address: a shared one
   * would let a client use up everyone else's, and tell them that others invited that person.
   */
  async takeMail(actor: RequestAuth, email: string, invitedTo: readonly string[]): Promise<void> {
    const take = (key: string, max: number) => takeRateLimit(this.db.authDb, key, max, 3_600_000);
    if (
      actor.scope.clientIds !== "all" &&
      !(await take(`pns-invites-from:${actor.userId}`, CLIENT_INVITES_PER_HOUR))
    )
      throw tooManyInvites("Too many invites in the last hour. Try again later.");
    const { orgId, clientIds } = actor.scope;
    for (const from of clientIds === "all" ? ["staff"] : new Set(invitedTo)) {
      const to = this.lockout.keyFor(`${orgId}:${from}:${email.trim().toLowerCase()}`);
      if (!(await take(`pns-invites-to:${to}`, MAILS_PER_ADDRESS)))
        throw tooManyInvites("This address got several invites already. Try again in an hour.");
    }
  }

  /**
   * Creates (or replaces) the open invite and sends it. Returns the link, or null
   * when the email belongs to an existing account (that owner got a notice instead).
   */
  async send(
    inviter: Inviter,
    input: InviteInput,
    opts: { printOnly?: boolean; resentFrom?: string } = {},
  ): Promise<string | null> {
    const startedAt = performance.now();
    const answerTogether = async () => {
      // Our staff may know why, so they don't wait.
      if (inviter.scope.clientIds === "all") return;
      await sleep(Math.max(0, startedAt + NOTHING_CREATED_MS - performance.now()));
    };
    const email = input.email.trim().toLowerCase();
    const token = newToken();
    const attempt = () => this.#createInvite(inviter, input, email, token, opts);
    const created = await attempt().catch((e: unknown) => {
      if (!isNewEmailRace(e)) throw e;
      // The other invite committed first; this pass finds its account (spec 0009).
      return attempt();
    });

    if ("pendingElsewhere" in created) {
      // No email: they have no account yet, and their first invite is still theirs to use.
      // Our admins are told instead (spec 0010). Not awaited: it must not delay the answer.
      this.#log.log({ event: "invite.pending_elsewhere", orgId: inviter.scope.orgId });
      this.background.add(this.#recordBlocked(inviter, input, created.pendingElsewhere));
      await answerTogether();
      return null;
    }
    if ("existing" in created) {
      // Not awaited: a slow mail would tell this case from the one above.
      this.background.add(
        this.mailer
          .send({
            kind: "existing_account",
            to: created.existing.email,
            name: created.existing.name,
          })
          .catch(() => this.#log.warn({ event: "invite.notice_failed" })),
      );
      this.#log.log({ event: "invite.existing_account", orgId: inviter.scope.orgId });
      await answerTogether();
      return null;
    }

    const link = `${this.#webOrigin}/invite#t=${token}`;
    if (!opts.printOnly)
      await this.#mail({
        kind: "invite",
        to: email,
        name: input.name,
        orgName: created.orgName,
        link,
      });
    await this.#markSent(inviter, created.inviteId);
    this.#log.log({
      event: "invite.created",
      orgId: inviter.scope.orgId,
      userId: created.userId,
    });
    return link;
  }

  /**
   * Two factor reset (AC-13): ends the user's sessions, removes their password and two
   * factor, and sends a 7 day recovery link. The terminal (no user id) prints it instead.
   */
  async sendRecovery(inviter: Inviter, userId: string, resentFrom?: string): Promise<string> {
    const token = newToken();
    const created = await this.db.withScope(inviter.scope, async (tx) => {
      const [user] = await tx
        .select({ email: s.users.email, name: s.users.name, status: s.users.status })
        .from(s.users)
        .where(eq(s.users.id, userId))
        // The same lock, in the same order, as accept: a reset that overlaps an
        // accept waits for it and then removes the fresh credential.
        .for("update");
      if (!user) throw new ApiError(404, "NOT_FOUND", "User not found");
      // An invited user's open invite carries their clients and warehouses; a recovery
      // link would replace it and leave them with none.
      if (user.status !== "active") {
        throw new ApiError(
          409,
          "USER_NOT_ACTIVE",
          "This account isn't active. If they were invited, send the invite again",
        );
      }
      const [org] = await tx
        .select({ name: s.organizations.name })
        .from(s.organizations)
        .where(eq(s.organizations.id, inviter.scope.orgId));
      // Two factor, password and every session, through the one function that may
      // remove them (ADR 0005); it checks the org and the all clients scope itself.
      // Only an admin (all clients) reaches this today; should the function still
      // refuse, the user is answered as not found, never a 500.
      await tx.execute(sql`select app.auth_reset_credentials(${userId})`).catch((e: unknown) => {
        if (isRefusedByAuth(e)) throw new ApiError(404, "NOT_FOUND", "User not found");
        throw e;
      });
      await this.#revokeOpen(tx, userId);
      const [invite] = await tx
        .insert(s.invites)
        .values({
          orgId: inviter.scope.orgId,
          kind: "recovery",
          userId,
          clientIds: [],
          invitedBy: inviter.userId,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        })
        .returning({ id: s.invites.id });
      await recordAudit(
        tx,
        resentFrom
          ? { action: "invite.resent", orgId: inviter.scope.orgId, targetId: resentFrom }
          : {
              action: "user.two_factor_reset",
              orgId: inviter.scope.orgId,
              targetId: userId,
              changedFields: ["two_factor_enabled", "password"],
            },
      );
      return { inviteId: invite!.id, email: user.email, name: user.name, orgName: org?.name ?? "" };
    });
    const link = `${this.#webOrigin}/invite#t=${token}`;
    if (inviter.userId)
      await this.#mail({
        kind: "recovery",
        to: created.email,
        name: created.name,
        orgName: created.orgName,
        link,
      });
    await this.#markSent(inviter, created.inviteId);
    this.#log.log({ event: "auth.two_factor_reset", orgId: inviter.scope.orgId, userId });
    return link;
  }

  /** One audit row per client the refused invite named. A failure is logged, never shown. */
  async #recordBlocked(inviter: Inviter, input: InviteInput, userId: string): Promise<void> {
    const { orgId } = inviter.scope;
    try {
      await this.db.withScope(inviter.scope, async (tx) => {
        for (const clientId of new Set(input.clientIds))
          await recordAudit(tx, {
            action: "invite.blocked",
            orgId,
            clientId,
            targetId: userId,
            details: { role: input.role },
          });
      });
    } catch (e) {
      const error = e instanceof Error ? e.name : "unknown";
      const code = pgError(e)?.code;
      this.#log.error({ event: "audit.write_failed", action: "invite.blocked", error, code });
    }
  }

  async #mail(message: Parameters<Mailer["send"]>[0]): Promise<void> {
    try {
      await this.mailer.send(message);
    } catch (e) {
      if (e instanceof EmailSendError) throw emailFailed();
      throw e;
    }
  }

  async #markSent(inviter: Inviter, inviteId: string): Promise<void> {
    await this.db.withScope(inviter.scope, (tx) =>
      tx
        .update(s.invites)
        .set({ sentAt: sql`now()` })
        .where(eq(s.invites.id, inviteId)),
    );
  }

  /**
   * One pass of an invite: the cross org email lookup on the auth login (outside
   * the tenant transaction, ADR 0005), then one tenant transaction that writes the
   * users row, the auth user (through the `app.auth_*` functions), the invite and
   * its audit row.
   */
  async #createInvite(
    inviter: Inviter,
    input: InviteInput,
    email: string,
    token: string,
    opts: { resentFrom?: string },
  ) {
    // auth.user is global (no RLS), so it finds the email in any org.
    const [existing] = await this.db.authDb
      .select({ id: s.authUser.id, orgId: s.authUser.orgId, name: s.authUser.name })
      .from(s.authUser)
      .where(eq(s.authUser.email, email));
    const write = this.db.withScope(inviter.scope, async (tx) => {
      const [org] = await tx
        .select({ name: s.organizations.name })
        .from(s.organizations)
        .where(eq(s.organizations.id, inviter.scope.orgId));
      if (!org) throw notAllowed();
      await this.#assertRoomToInvite(tx, inviter, existing?.id);
      await this.#checkScopesExist(tx, input);

      let userId: string;
      if (existing) {
        const reusable = await this.#reusableInvited(tx, existing.id, existing.orgId, inviter);
        if (!reusable) return { existing: { email, name: existing.name } } as const;
        userId = existing.id;
        await tx
          .update(s.users)
          .set({ role: input.role, name: input.name })
          .where(eq(s.users.id, userId));
        await tx.execute(sql`select app.auth_set_invited_name(${userId})`);
        await this.#revokeOpen(tx, userId);
      } else {
        const [u] = await tx
          .insert(s.users)
          .values({
            orgId: inviter.scope.orgId,
            email,
            name: input.name,
            role: input.role,
            status: "invited",
          })
          .returning({ id: s.users.id });
        userId = u!.id;
        // Copies id, org, email and name from the users row just written.
        await tx.execute(sql`select app.auth_create_invited_user(${userId})`);
      }
      // The scopes travel on the invite and become user_scopes rows on accept.
      const [invite] = await tx
        .insert(s.invites)
        .values({
          orgId: inviter.scope.orgId,
          kind: "invite",
          userId,
          clientIds: [...new Set(input.clientIds ?? [])],
          warehouseIds: [...new Set(input.warehouseIds ?? [])],
          invitedBy: inviter.userId,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        })
        .returning({ id: s.invites.id });
      // Spec 0006 AC-4: in the same transaction as the invite.
      const clientId = auditClientId(input.clientIds ?? []);
      if (opts.resentFrom) {
        await recordAudit(tx, {
          action: "invite.resent",
          orgId: inviter.scope.orgId,
          clientId,
          targetId: opts.resentFrom,
        });
      } else {
        await recordAudit(tx, {
          action: "invite.created",
          orgId: inviter.scope.orgId,
          clientId,
          targetId: invite!.id,
          details: {
            role: input.role,
            clientCount: new Set(input.clientIds ?? []).size,
            warehouseCount: new Set(input.warehouseIds ?? []).size,
          },
        });
      }
      return { inviteId: invite!.id, userId, orgName: org.name };
    });
    return write.catch((e: unknown) => {
      // Rolled back. The same answer as any existing account, so a client admin can't
      // learn that another client invited this person. Someone who sees every invite
      // can't get here, so for them it is a real error.
      if (inviter.scope.clientIds !== "all" && existing && isOpenInviteElsewhere(e)) {
        return { pendingElsewhere: existing.id } as const;
      }
      throw e;
    });
  }

  /**
   * A client user may not fill our user list with addresses that aren't theirs. Runs
   * inside the transaction that writes the invite, with one lock per client, so two
   * invites at the same moment count one after the other. An invite this one replaces
   * is left out. Checked before anything is known about the address, so the answer
   * never tells whether it has an account.
   */
  async #assertRoomToInvite(tx: Tx, inviter: Inviter, replaces?: string): Promise<void> {
    const { orgId, clientIds } = inviter.scope;
    if (clientIds === "all") return;
    for (const id of [...clientIds].sort())
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`invites|${orgId}|${id}`}, 0))`,
      );
    const [open] = await tx
      .select({ n: count() })
      .from(s.invites)
      .where(
        and(
          isNull(s.invites.acceptedAt),
          isNull(s.invites.revokedAt),
          gt(s.invites.expiresAt, new Date()),
          replaces ? ne(s.invites.userId, replaces) : undefined,
        ),
      );
    if ((open?.n ?? 0) >= CLIENT_OPEN_INVITES)
      throw tooManyInvites("Too many invites are still open. Revoke some first.");
  }

  async #checkScopesExist(tx: Tx, input: InviteInput): Promise<void> {
    const unknown = (field: string) =>
      new ApiError(422, "INVITE_SCOPE_INVALID", "Unknown warehouse or client", { field });
    const wh = [...new Set(input.warehouseIds ?? [])];
    if (wh.length > 0) {
      const rows = await tx
        .select({ id: s.warehouses.id })
        .from(s.warehouses)
        .where(inArray(s.warehouses.id, wh));
      if (rows.length !== wh.length) throw unknown("warehouseIds");
    }
    const cl = [...new Set(input.clientIds ?? [])];
    if (cl.length > 0) {
      // RLS: only clients in the inviter's scope are visible.
      const rows = await tx
        .select({ status: s.clients.status, archivedAt: s.clients.archivedAt })
        .from(s.clients)
        .where(inArray(s.clients.id, cl));
      if (rows.length !== cl.length) throw unknown("clientIds");
      if (rows.some((c) => c.status === "archived" || c.archivedAt !== null))
        throw clientArchived();
    }
  }

  /**
   * An existing email may be invited again only while it is still `invited` in this
   * org, and only if its open invite is wholly inside the inviter's clients. Row level
   * security may hide that invite completely; then the one open invite rule refuses the
   * insert and `#createInvite` answers for it.
   */
  async #reusableInvited(
    tx: Tx,
    userId: string,
    orgId: string,
    inviter: Inviter,
  ): Promise<boolean> {
    if (orgId !== inviter.scope.orgId) return false;
    // Lock the user first, as accept does, so a replace and an accept run one after
    // the other: if the accept wins, this sees `active` and changes nothing.
    const [u] = await tx
      .select({ status: s.users.status })
      .from(s.users)
      .where(eq(s.users.id, userId))
      .for("update");
    if (u?.status !== "invited") return false;
    const open = await tx.execute<{ visible: boolean }>(sql`
      select app.invite_clients_visible(client_ids) as visible from invites
       where user_id = ${userId} and accepted_at is null and revoked_at is null`);
    return open.rows.every((r) => r.visible);
  }

  async #revokeOpen(tx: Tx, userId: string): Promise<void> {
    // Revoke guard: no expiry check, so an expired invite frees its slot too.
    await tx
      .update(s.invites)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(s.invites.userId, userId),
          isNull(s.invites.acceptedAt),
          isNull(s.invites.revokedAt),
        ),
      );
  }
}
