import { Controller, Get, Inject, Query } from "@nestjs/common";
import { schema as s, type Database } from "@pns/db";
import { auditActions, type AuditAction } from "@pns/shared";
import { and, desc, eq, gte, lt, type SQL } from "drizzle-orm";
import { z } from "zod";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { afterCursor, encodeCursor, exactTime, pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { DATABASE } from "../infra.module";

const ACTION_NAMES = Object.keys(auditActions) as [AuditAction, ...AuditAction[]];
const TARGET_TYPES = [
  ...new Set(
    Object.values(auditActions)
      .map((a) => a.targetType)
      .filter((t): t is NonNullable<typeof t> => t !== null),
  ),
] as [string, ...string[]];

export const auditQuerySchema = pageQuerySchema.extend({
  action: z.enum(ACTION_NAMES).optional(),
  targetType: z.enum(TARGET_TYPES).optional(),
  targetId: z.uuid().optional(),
  actorUserId: z.uuid().optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

/**
 * `GET /api/v1/audit` (spec 0006 AC-6): the org's audit trail, newest first, admins
 * only. Rows carry ids, field names and safe details, never personal data. Row level
 * security limits rows to the caller's org and refuses callers without all clients.
 */
@Controller("v1/audit")
export class AuditController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get()
  @Can("audit.read")
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    const q = parseInput(auditQuerySchema, query);
    const a = s.auditLog;
    const where: (SQL | undefined)[] = [
      q.action ? eq(a.action, q.action) : undefined,
      q.targetType ? eq(a.targetType, q.targetType) : undefined,
      q.targetId ? eq(a.targetId, q.targetId) : undefined,
      q.actorUserId ? eq(a.actorUserId, q.actorUserId) : undefined,
      q.from ? gte(a.occurredAt, new Date(q.from)) : undefined,
      q.to ? lt(a.occurredAt, new Date(q.to)) : undefined,
      afterCursor(a.occurredAt, a.id, q.cursor),
    ];
    return this.db.withScope(auth.scope, async (tx) => {
      const rows = await tx
        .select({
          id: a.id,
          occurredAt: a.occurredAt,
          at: exactTime(a.occurredAt),
          actorKind: a.actorKind,
          actorUserId: a.actorUserId,
          clientId: a.clientId,
          action: a.action,
          targetType: a.targetType,
          targetId: a.targetId,
          changedFields: a.changedFields,
          details: a.details,
        })
        .from(a)
        .where(and(...where))
        .orderBy(desc(a.occurredAt), desc(a.id))
        .limit(q.limit + 1);
      const more = rows.length > q.limit;
      const page = more ? rows.slice(0, q.limit) : rows;
      const last = page.at(-1);
      return {
        items: page.map(({ at: _at, occurredAt, ...r }) => ({
          ...r,
          occurredAt: occurredAt.toISOString(),
        })),
        nextCursor: more && last ? encodeCursor(last.at, last.id) : null,
      };
    });
  }
}
