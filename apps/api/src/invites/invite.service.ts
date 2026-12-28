import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  recordAudit,
  schema as s,
  type Database,
  type TenantScope,
  type Tx,
  withBootstrapScope,
} from "@pns/db";
import { can, roleKind, type Role } from "@pns/domain";
import {
  inviteListSchema,
  inviteOptionsSchema,
  type InviteList,
  type InviteOptions,
} from "@pns/shared";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
import { clientArchived, invalidInvite, notAllowed } from "./invite-errors";
import {
  assertPlainName,
  assertScopesFit,
  auditClientId,
  statusOf,
  type InviteInput,
} from "./invite-rules";
import { InviteSender, type Inviter } from "./invite-sender";
import { INVITE_TTL_MS } from "./tokens";

/**
 * Invites and recovery links (spec 0004). Every write runs in the caller's tenant
 * scope, so row level security backs the rules checked here.
 */
@Injectable()
export class InviteService {
  readonly #log = new Logger("Invites");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(InviteSender) private readonly sender: InviteSender,
  ) {}

  /** The route's @Can already checked the role (spec 0005); this guards direct callers. */
  #assertManager(actor: { role: Role }): void {
    if (!can(actor.role, "invites.manage")) throw new ApiError(403, "FORBIDDEN", "Not allowed");
  }

  /** The validation table (AC-12): who may invite which role, with which scopes. */
  authorize(actor: { role: Role; scope: TenantScope }, input: InviteInput): void {
    const clientIds = input.clientIds ?? [];
    const warehouseIds = input.warehouseIds ?? [];
    this.#assertManager(actor);
    // Only staff with every client may invite staff; a client admin only into their clients.
    if (actor.scope.clientIds !== "all") {
      if (roleKind(input.role) !== "client") throw notAllowed();
      const mine = actor.scope.clientIds;
      if (!clientIds.every((id) => mine.includes(id))) throw notAllowed();
    }
    assertScopesFit(input.role, { clientIds, warehouseIds });
  }

  /**
   * A client user's own archived client is outside their scope, so `authorize` would only say
   * that the invite isn't allowed (spec 0024 AC-8). Named here only when every client that is
   * out of scope is archived and in the caller's own scope rows: any other client, archived or
   * not, keeps the plain refusal.
   */
  async #refuseOwnArchived(actor: RequestAuth, input: InviteInput): Promise<void> {
    const { clientIds: mine, orgId } = actor.scope;
    if (mine === "all" || roleKind(input.role) !== "client") return;
    if (!can(actor.role, "invites.manage")) return;
    const outside = [...new Set(input.clientIds ?? [])].filter((id) => !mine.includes(id));
    if (outside.length === 0) return;
    // Org wide, as `resolveScope`: under the caller's scope an archived client can't be read.
    const own = await withBootstrapScope(this.db, orgId, (tx) =>
      tx
        .select({ id: s.clients.id })
        .from(s.userScopes)
        .innerJoin(s.clients, eq(s.clients.id, s.userScopes.clientId))
        .where(
          and(
            eq(s.userScopes.userId, actor.userId),
            inArray(s.clients.id, outside),
            or(eq(s.clients.status, "archived"), isNotNull(s.clients.archivedAt)),
          ),
        ),
    );
    if (own.length === outside.length) throw clientArchived();
  }

  /** `POST /invites`. The answer is the same when the email already has an account. */
  async create(actor: RequestAuth, input: InviteInput): Promise<{ status: "sent" }> {
    await this.#refuseOwnArchived(actor, input);
    this.authorize(actor, input);
    assertPlainName(input.name);
    await this.sender.takeMail(actor, input.email, input.clientIds ?? []);
    await this.sender.send({ userId: actor.userId, scope: actor.scope }, input);
    return { status: "sent" };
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
    const link = await this.sender.send(
      { userId: null, scope: { orgId, clientIds: "all", userId: null } },
      { email, name, role: "admin" },
      { printOnly: true },
    );
    if (!link) throw new Error("An account with this email already exists elsewhere");
    return link;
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
        // Archived means either mark (spec 0008): nobody is invited to such a client.
        .where(and(isNull(s.clients.archivedAt), ne(s.clients.status, "archived")))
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
      await this.sender.sendRecovery({ userId: actor.userId, scope: actor.scope }, row.userId, id);
    } else {
      const { clientIds } = actor.scope;
      // Visible because its other client is theirs; a new link may not name an archived one.
      if (clientIds !== "all" && !row.clientIds.every((c) => clientIds.includes(c))) {
        throw new ApiError(
          409,
          "CLIENT_ARCHIVED",
          "This invite names an archived client. Revoke it and invite the person again",
        );
      }
      await this.sender.takeMail(actor, row.email, row.clientIds);
      assertScopesFit(row.role, { clientIds: row.clientIds, warehouseIds: row.warehouseIds });
      await this.sender.send(
        { userId: actor.userId, scope: actor.scope },
        {
          email: row.email,
          name: row.name,
          role: row.role,
          warehouseIds: row.warehouseIds,
          clientIds: row.clientIds,
        },
        { resentFrom: id },
      );
    }
    this.#log.log({ event: "invite.resent", orgId: actor.orgId, inviteId: id });
    return { status: "sent", expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString() };
  }

  /** Two factor reset (AC-13). Returns the recovery link, for the terminal to print. */
  resetTwoFactor(inviter: Inviter, userId: string): Promise<string> {
    return this.sender.sendRecovery(inviter, userId);
  }
}
