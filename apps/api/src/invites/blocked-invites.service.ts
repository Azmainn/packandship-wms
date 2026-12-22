import { Inject, Injectable } from "@nestjs/common";
import { schema as s, type Database } from "@pns/db";
import { blockingInvitesSchema, type BlockingInvites } from "@pns/shared";
import { alias } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, gt, inArray, isNull, max, not, or, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { DATABASE } from "../infra.module";
import { statusOf } from "./invite-rules";

const MAX_ITEMS = 50;

/**
 * Open invites that keep another client from inviting the same person (spec 0010). Read
 * from the open invites and the `invite.blocked` audit rows, so nothing is stored for it
 * and it ends by itself. Row level security shows those audit rows to admins only.
 */
@Injectable()
export class BlockedInvitesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** `GET /invites/blocking`: newest try first. */
  list(actor: RequestAuth): Promise<BlockingInvites> {
    const triedOnOpenInvite = and(
      eq(s.auditLog.orgId, s.invites.orgId),
      eq(s.auditLog.targetType, "user"),
      eq(s.auditLog.targetId, s.invites.userId),
      eq(s.auditLog.action, "invite.blocked"),
      isNull(s.invites.acceptedAt),
      isNull(s.invites.revokedAt),
      eq(s.invites.kind, "invite"),
      // A staff or recovery invite names no client, so no client is waiting for its answer.
      sql`cardinality(${s.invites.clientIds}) > 0`,
      // An open invite that includes the client answers the tries made before its mail went
      // out. A later one still shows: a client can't see an invite it shares with another.
      or(
        not(sql`${s.auditLog.clientId} = any (${s.invites.clientIds})`),
        gt(s.auditLog.occurredAt, sql`coalesce(${s.invites.sentAt}, ${s.invites.createdAt})`),
      ),
    );
    return this.db.withScope(actor.scope, async (tx) => {
      const lastTry = max(s.auditLog.occurredAt);
      const found = await tx
        .select({
          id: s.invites.id,
          email: s.users.email,
          name: s.users.name,
          role: s.users.role,
          clientIds: s.invites.clientIds,
          sentAt: s.invites.sentAt,
          acceptedAt: s.invites.acceptedAt,
          revokedAt: s.invites.revokedAt,
          expiresAt: s.invites.expiresAt,
        })
        .from(s.invites)
        .innerJoin(s.users, eq(s.users.id, s.invites.userId))
        .innerJoin(s.auditLog, triedOnOpenInvite)
        .groupBy(s.invites.id, s.users.id)
        .orderBy(desc(lastTry), desc(s.invites.id))
        .limit(MAX_ITEMS + 1);
      const invites = found.slice(0, MAX_ITEMS);
      if (invites.length === 0) return { items: [], truncated: false };

      // The newest try of each client on each invite, with how many there were.
      const by = alias(s.users, "tried_by");
      const tries = await tx
        .selectDistinctOn([s.invites.id, s.auditLog.clientId], {
          inviteId: s.invites.id,
          clientId: s.auditLog.clientId,
          clientName: s.clients.name,
          count: sql<number>`(count(*) over (partition by ${s.invites.id}, ${s.auditLog.clientId}))::int`,
          lastAt: s.auditLog.occurredAt,
          lastRole: sql<string>`${s.auditLog.details}->>'role'`,
          byName: by.name,
          byEmail: by.email,
        })
        .from(s.invites)
        .innerJoin(s.auditLog, triedOnOpenInvite)
        .innerJoin(s.clients, eq(s.clients.id, s.auditLog.clientId))
        .innerJoin(by, eq(by.id, s.auditLog.actorUserId))
        .where(
          inArray(
            s.invites.id,
            invites.map((i) => i.id),
          ),
        )
        .orderBy(
          s.invites.id,
          s.auditLog.clientId,
          desc(s.auditLog.occurredAt),
          desc(s.auditLog.id),
        );
      const clients = await tx
        .select({ id: s.clients.id, name: s.clients.name })
        .from(s.clients)
        .where(inArray(s.clients.id, [...new Set(invites.flatMap((i) => i.clientIds))]))
        .orderBy(asc(s.clients.name), asc(s.clients.id));

      return blockingInvitesSchema.parse({
        items: invites.map((i) => ({
          id: i.id,
          email: i.email,
          name: i.name,
          role: i.role,
          status: statusOf(i),
          clients: clients.filter((c) => i.clientIds.includes(c.id)),
          attempts: tries
            .filter((t) => t.inviteId === i.id)
            .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime())
            .map((t) => ({
              clientId: t.clientId,
              clientName: t.clientName,
              count: t.count,
              lastAt: t.lastAt.toISOString(),
              lastRole: t.lastRole,
              lastBy: { name: t.byName, email: t.byEmail },
            })),
        })),
        truncated: found.length > MAX_ITEMS,
      });
    });
  }
}
