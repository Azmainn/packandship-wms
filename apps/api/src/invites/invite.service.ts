import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  recordAudit,
  schema as s,
  type Database,
  type TenantScope,
  type Tx,
  withBootstrapScope,
} from "@pns/db";
import {
  ROLES,
  can,
  mfaRequired,
  roleKind,
  scopesFitRole,
  type Role,
  type ScopeGrant,
} from "@pns/domain";
import { EmailSendError, type Mailer } from "@pns/integrations-email";
import {
  inviteListSchema,
  inviteOptionsSchema,
  type InviteList,
  type InviteOptions,
  type InviteStatus,
} from "@pns/shared";
import { serializeSignedCookie } from "better-call";
import { and, asc, count, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { type Auth } from "../auth/auth";
import { takeRateLimit } from "../auth/ip-limit";
import type { Lockout } from "../auth/lockout";
import type { PasswordPolicy } from "../auth/password-policy";
import type { RequestAuth } from "../auth/request-auth";
import { AUTH, LOCKOUT, MAILER, PASSWORDS } from "../auth/tokens";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import type { ApiEnv } from "../config/env";
import { DATABASE } from "../infra.module";
import { hashToken, INVITE_TTL_MS, newToken } from "./tokens";

/** Letters of any script, and the marks real names use (· ・ – and the Persian joiners). */
const NAME_CHARACTERS = /^[\p{L}\p{M}\p{Nd} .,'’()&\-\u00a0\u00b7\u30fb\u2013\u200c\u200d]+$/u;

/**
 * The name opens the mail we send, so it may hold a name and not a message (security
 * audit S-8): short, no link, address, line break or phone number. The answer says which
 * rule it broke. "Pack Station 2" is fine.
 */
function assertPlainName(name: string): void {
  const problem =
    name.length > 60 || name.split(/\s+/).length > 7
      ? "Use a shorter name: at most 60 characters and 7 words"
      : !NAME_CHARACTERS.test(name) || /\p{M}{4}/u.test(name)
        ? "Use a plain name: letters, digits, spaces and . , ' - ( ) & only"
        : /\.\p{L}{2}/u.test(name)
          ? "Put a space after the full stop in the name"
          : (name.match(/\p{Nd}/gu) ?? []).length > 4
            ? "Use a name with at most 4 digits"
            : null;
  if (problem) throw new ApiError(422, "INVITE_NAME_INVALID", problem);
}

/** Invite mails one address can get per hour from one client, or from the staff. */
const MAILS_PER_ADDRESS = 5;
/** Invites one client user can send per hour. Staff have no such limit. */
const CLIENT_INVITES_PER_HOUR = 30;
/** Links that still work, for all of a client user's clients together. */
const CLIENT_OPEN_INVITES = 50;

export const inviteInputSchema = z.object({
  email: z.email().max(254),
  name: z.string().trim().min(1).max(120),
  role: z.enum(ROLES),
  clientIds: z.array(z.uuid()).max(100).optional(),
  warehouseIds: z.array(z.uuid()).max(100).optional(),
});
export type InviteInput = z.infer<typeof inviteInputSchema>;

/** Role and scopes agree (spec 0005 AC-12), or 422 naming the field to fix. */
function assertScopesFit(role: Role, grant: ScopeGrant): void {
  if (scopesFitRole(role, grant)) return;
  const kind = roleKind(role);
  const field =
    kind === "warehouse"
      ? grant.clientIds.length > 0
        ? "clientIds"
        : "warehouseIds"
      : kind === "client"
        ? grant.warehouseIds.length > 0
          ? "warehouseIds"
          : "clientIds"
        : grant.clientIds.length > 0
          ? "clientIds"
          : "warehouseIds";
  throw new ApiError(422, "INVITE_SCOPE_INVALID", "This role needs different scopes", { field });
}

const notAllowed = () => new ApiError(403, "INVITE_NOT_ALLOWED", "You can't send this invite");
const tooManyInvites = (message: string) => new ApiError(429, "TOO_MANY_INVITES", message);
const invalidInvite = () => new ApiError(410, "INVITE_INVALID", "This invite is no longer valid");
/** The SQLSTATE behind a query error (Drizzle wraps pg's error in `cause`). */
function pgError(e: unknown): { code?: string; constraint?: string } | undefined {
  for (let cur = e as { code?: unknown; constraint?: unknown; cause?: unknown } | undefined; cur;) {
    if (typeof cur.code === "string") {
      return {
        code: cur.code,
        ...(typeof cur.constraint === "string" ? { constraint: cur.constraint } : {}),
      };
    }
    cur = cur.cause as typeof cur;
  }
  return undefined;
}

/** Refusal raised by the `app.auth_*` functions (migration 0006). */
const AUTH_FN_REFUSED = "PA001";

/**
 * Two invites for one new email at the same moment: both looked the email up before
 * either committed, so the second insert hits a unique email (the users row or the
 * auth user). Worth one retry from the lookup, which then finds the account.
 */
function isNewEmailRace(e: unknown): boolean {
  const err = pgError(e);
  return (
    err?.code === "23505" &&
    (err.constraint === "users_email_key" || err.constraint === "user_email_key")
  );
}

/**
 * The email already has an open invite. The inviter's own open invites were just
 * revoked, so this one is outside their scope and row level security hid it.
 */
function isOpenInviteElsewhere(e: unknown): boolean {
  const err = pgError(e);
  return err?.code === "23505" && err.constraint === "invites_one_open_per_user";
}

/**
 * The `client_id` of an invite's audit rows (spec 0009 AC-11): the client when the
 * invite names exactly one, else null.
 */
function auditClientId(clientIds: readonly string[]): string | null {
  const unique = [...new Set(clientIds)];
  return unique.length === 1 ? unique[0]! : null;
}

const emailFailed = () =>
  new ApiError(502, "EMAIL_SEND_FAILED", "The email could not be sent. Try resending.");

function statusOf(row: {
  sentAt: Date | null;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date;
}): InviteStatus {
  if (row.acceptedAt) return "accepted";
  if (row.revokedAt) return "revoked";
  if (row.expiresAt.getTime() <= Date.now()) return "expired";
  return row.sentAt ? "sent" : "pending";
}

/** Who sends an invite: a signed in user, or the terminal (first admin, recovery). */
export interface Inviter {
  userId: string | null;
  scope: TenantScope;
}

/**
 * Invites and recovery links (spec 0004). Every write runs in the caller's tenant
 * scope, so row level security backs the rules checked here.
 */
@Injectable()
export class InviteService {
  readonly #log = new Logger("Invites");
  readonly #webOrigin: string;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(PASSWORDS) private readonly passwords: PasswordPolicy,
    @Inject(LOCKOUT) private readonly lockout: Lockout,
    @Inject(ConfigService) config: ConfigService<ApiEnv, true>,
  ) {
    this.#webOrigin = new URL(config.get("WEB_ORIGIN", { infer: true })).origin;
  }

  /** The validation table (AC-12): who may invite which role, with which scopes. */
  authorize(actor: { role: Role; scope: TenantScope }, input: InviteInput): void {
    const clientIds = input.clientIds ?? [];
    const warehouseIds = input.warehouseIds ?? [];
    // The route's @Can already checked the role (spec 0005); this guards direct callers.
    if (!can(actor.role, "invites.manage")) throw new ApiError(403, "FORBIDDEN", "Not allowed");
    // Only staff with every client may invite staff; a client admin only into their clients.
    if (actor.scope.clientIds !== "all") {
      if (roleKind(input.role) !== "client") throw notAllowed();
      const mine = actor.scope.clientIds;
      if (!clientIds.every((id) => mine.includes(id))) throw notAllowed();
    }
    assertScopesFit(input.role, { clientIds, warehouseIds });
  }

  /** `POST /invites`. The answer is the same when the email already has an account. */
  async create(actor: RequestAuth, input: InviteInput): Promise<{ status: "sent" }> {
    this.authorize(actor, input);
    assertPlainName(input.name);
    await this.#takeMail(actor, input.email, input.clientIds ?? []);
    await this.#send({ userId: actor.userId, scope: actor.scope }, input, "invite");
    return { status: "sent" };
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

  /**
   * Counts one invite mail, against the sender (client users) and against the address.
   * Each org's staff and each invited client has its own count per address: a shared one
   * would let a client use up everyone else's, and tell them that others invited that person.
   */
  async #takeMail(actor: RequestAuth, email: string, invitedTo: readonly string[]): Promise<void> {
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
   * Terminal path (`auth:invite-admin`, AC-15): the org's first admin. Returns the
   * link to print. Refuses once the org has an active admin.
   */
  async issueFirstAdmin(orgId: string, email: string, name: string): Promise<string> {
    const active = await withBootstrapScope(this.db, orgId, async (tx) => {
      const rows = await tx
        .select({ id: s.users.id })
        .from(s.users)
        .where(and(eq(s.users.role, "admin"), eq(s.users.status, "active")))
        .limit(1);
      return rows.length > 0;
    });
    if (active) throw new Error("This organization already has an active admin");
    const link = await this.#send(
      { userId: null, scope: { orgId, clientIds: "all", userId: null } },
      { email, name, role: "admin" },
      "invite",
      { printOnly: true },
    );
    if (!link) throw new Error("An account with this email already exists elsewhere");
    return link;
  }

  /**
   * Creates (or replaces) the open invite and sends it. Returns the link, or null
   * when the email belongs to an existing account (that owner got a notice instead).
   */
  async #send(
    inviter: Inviter,
    input: InviteInput,
    kind: "invite" | "recovery",
    opts: { printOnly?: boolean; resentFrom?: string } = {},
  ): Promise<string | null> {
    const email = input.email.trim().toLowerCase();
    const token = newToken();
    const attempt = () => this.#createInvite(inviter, input, kind, email, token, opts);
    const created = await attempt().catch((e: unknown) => {
      if (!isNewEmailRace(e)) throw e;
      // The other invite committed first; this pass finds its account (spec 0009).
      return attempt();
    });

    if ("pendingElsewhere" in created) {
      // No email: they have no account yet, and their first invite is still theirs to use.
      this.#log.log({ event: "invite.pending_elsewhere", orgId: inviter.scope.orgId });
      return null;
    }
    if ("existing" in created) {
      await this.mailer
        .send({ kind: "existing_account", to: created.existing.email, name: created.existing.name })
        .catch(() => this.#log.warn({ event: "invite.notice_failed" }));
      this.#log.log({ event: "invite.existing_account", orgId: inviter.scope.orgId });
      return null;
    }

    const link = `${this.#webOrigin}/invite#t=${token}`;
    if (!opts.printOnly)
      await this.#mail({
        kind,
        to: email,
        name: input.name,
        orgName: created.orgName,
        link,
      });
    await this.#markSent(inviter, created.inviteId);
    this.#log.log({
      event: kind === "invite" ? "invite.created" : "invite.recovery_created",
      orgId: inviter.scope.orgId,
      userId: created.userId,
    });
    return link;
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
      tx.update(s.invites).set({ sentAt: new Date() }).where(eq(s.invites.id, inviteId)),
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
    kind: "invite" | "recovery",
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
          kind,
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
      if (inviter.scope.clientIds !== "all" && isOpenInviteElsewhere(e)) {
        return { pendingElsewhere: true } as const;
      }
      throw e;
    });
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
        .select({ id: s.clients.id })
        .from(s.clients)
        .where(inArray(s.clients.id, cl));
      if (rows.length !== cl.length) throw unknown("clientIds");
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
      select app.clients_visible(client_ids) as visible from invites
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

  /** `GET /invites`: open and recent invites the caller can see (RLS filtered). */
  async list(actor: RequestAuth, cursor: string | undefined, limit: number): Promise<InviteList> {
    return this.db.withScope(actor.scope, async (tx) => {
      const rows = await tx
        .select({
          id: s.invites.id,
          email: s.users.email,
          name: s.users.name,
          role: s.users.role,
          clientIds: s.invites.clientIds,
          kind: s.invites.kind,
          expiresAt: s.invites.expiresAt,
          sentAt: s.invites.sentAt,
          acceptedAt: s.invites.acceptedAt,
          revokedAt: s.invites.revokedAt,
          at: exactTime(s.invites.createdAt),
        })
        .from(s.invites)
        .innerJoin(s.users, eq(s.users.id, s.invites.userId))
        .where(afterCursor(s.invites.createdAt, s.invites.id, cursor))
        .orderBy(desc(s.invites.createdAt), desc(s.invites.id))
        .limit(limit + 1);
      const { page, nextCursor } = toPage(rows, limit);
      return inviteListSchema.parse({
        items: page.map((r) => ({
          id: r.id,
          email: r.email,
          name: r.name,
          role: r.role,
          kind: r.kind,
          clientIds: r.clientIds,
          status: statusOf(r),
          expiresAt: r.expiresAt.toISOString(),
          sentAt: r.sentAt?.toISOString() ?? null,
        })),
        nextCursor,
      });
    });
  }

  /**
   * `GET /invites/options`: the clients and warehouses the caller may put on an
   * invite, for the invite form. Row level security does the filtering: a client
   * admin sees only their own clients and no warehouses.
   */
  options(actor: RequestAuth): Promise<InviteOptions> {
    return this.db.withScope(actor.scope, async (tx) => {
      const clients = await tx
        .select({ id: s.clients.id, code: s.clients.code, name: s.clients.name })
        .from(s.clients)
        .orderBy(asc(s.clients.code))
        .limit(500);
      const warehouses =
        actor.scope.clientIds === "all"
          ? await tx
              .select({ id: s.warehouses.id, code: s.warehouses.code, name: s.warehouses.name })
              .from(s.warehouses)
              .orderBy(asc(s.warehouses.code))
              .limit(100)
          : [];
      return inviteOptionsSchema.parse({ clients, warehouses });
    });
  }

  /** Loads an invite the actor may manage: visible by RLS, and (client admin) all clients theirs. */
  async #manageable(tx: Tx, id: string) {
    const [row] = await tx
      .select({
        id: s.invites.id,
        userId: s.invites.userId,
        kind: s.invites.kind,
        clientIds: s.invites.clientIds,
        warehouseIds: s.invites.warehouseIds,
        acceptedAt: s.invites.acceptedAt,
        revokedAt: s.invites.revokedAt,
        email: s.users.email,
        name: s.users.name,
        role: s.users.role,
      })
      .from(s.invites)
      .innerJoin(s.users, eq(s.users.id, s.invites.userId))
      .where(eq(s.invites.id, id));
    if (!row) throw new ApiError(404, "NOT_FOUND", "Invite not found");
    if (row.acceptedAt || row.revokedAt) throw invalidInvite();
    return row;
  }

  #assertManager(actor: RequestAuth): void {
    if (!can(actor.role, "invites.manage")) throw new ApiError(403, "FORBIDDEN", "Not allowed");
  }

  /** `POST /invites/:id/revoke`. Works on an expired invite too. */
  async revoke(actor: RequestAuth, id: string): Promise<{ revoked: true }> {
    this.#assertManager(actor);
    await this.db.withScope(actor.scope, async (tx) => {
      const row = await this.#manageable(tx, id);
      const done = await tx
        .update(s.invites)
        .set({ revokedAt: new Date() })
        .where(and(eq(s.invites.id, id), isNull(s.invites.acceptedAt), isNull(s.invites.revokedAt)))
        .returning({ id: s.invites.id });
      if (done.length === 0) throw invalidInvite();
      await recordAudit(tx, {
        action: "invite.revoked",
        orgId: actor.orgId,
        clientId: auditClientId(row.clientIds),
        targetId: id,
      });
    });
    this.#log.log({ event: "invite.revoked", orgId: actor.orgId, inviteId: id });
    return { revoked: true };
  }

  /** `POST /invites/:id/resend`: revokes the open invite and sends a new link. */
  async resend(actor: RequestAuth, id: string): Promise<{ status: "sent"; expiresAt: string }> {
    this.#assertManager(actor);
    const row = await this.db.withScope(actor.scope, (tx) => this.#manageable(tx, id));
    if (row.kind === "recovery") {
      await this.#sendRecovery({ userId: actor.userId, scope: actor.scope }, row.userId, id);
    } else {
      await this.#takeMail(actor, row.email, row.clientIds);
      assertScopesFit(row.role, { clientIds: row.clientIds, warehouseIds: row.warehouseIds });
      await this.#send(
        { userId: actor.userId, scope: actor.scope },
        {
          email: row.email,
          name: row.name,
          role: row.role,
          warehouseIds: row.warehouseIds,
          clientIds: row.clientIds,
        },
        "invite",
        { resentFrom: id },
      );
    }
    this.#log.log({ event: "invite.resent", orgId: actor.orgId, inviteId: id });
    return { status: "sent", expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString() };
  }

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
      if (pgError(e)?.code === AUTH_FN_REFUSED) throw invalidInvite();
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

  /**
   * Two factor reset (AC-13): ends the user's sessions, removes their password and
   * two factor, and sends a 7 day recovery link. `actor` null = the terminal.
   */
  async resetTwoFactor(inviter: Inviter, userId: string): Promise<string | null> {
    return this.#sendRecovery(inviter, userId);
  }

  async #sendRecovery(
    inviter: Inviter,
    userId: string,
    resentFrom?: string,
  ): Promise<string | null> {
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
        if (pgError(e)?.code === AUTH_FN_REFUSED)
          throw new ApiError(404, "NOT_FOUND", "User not found");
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
}
