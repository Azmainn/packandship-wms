import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";
import { schema as s, type Database } from "@pns/db";
import { and, desc, inArray, type SQL, sql } from "drizzle-orm";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { afterCursor, encodeCursor, exactTime, pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { DATABASE } from "../infra.module";
import { InviteService } from "../invites/invite.service";

/**
 * For a caller limited to some clients: users with at least one client scope, all of
 * them inside the caller's clients, and no warehouse scope (spec 0005 AC-7). Applied
 * in SQL before paging, so pages are never short.
 */
function withinClients(clientIds: readonly string[]): SQL {
  const mine = sql`${`{${clientIds.join(",")}}`}::uuid[]`;
  return sql`exists (select 1 from ${s.userScopes} us where us.user_id = ${s.users.id} and us.client_id is not null)
    and not exists (select 1 from ${s.userScopes} us where us.user_id = ${s.users.id}
                    and (us.client_id is null or not (us.client_id = any(${mine}))))`;
}

/** Users of the org (spec 0005: admins all, client admins their clients' users) and the two factor reset (spec 0004 AC-13). */
@Controller("v1/users")
export class UsersController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(InviteService) private readonly invites: InviteService,
  ) {}

  @Get()
  @Can("users.read")
  async list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    const { cursor, limit } = parseInput(pageQuerySchema, query);
    const rows = await this.db.withScope(auth.scope, (tx) =>
      tx
        .select({
          id: s.users.id,
          name: s.users.name,
          email: s.users.email,
          role: s.users.role,
          status: s.users.status,
          at: exactTime(s.users.createdAt),
        })
        .from(s.users)
        .where(
          and(
            afterCursor(s.users.createdAt, s.users.id, cursor),
            auth.scope.clientIds === "all" ? undefined : withinClients(auth.scope.clientIds),
          ),
        )
        .orderBy(desc(s.users.createdAt), desc(s.users.id))
        .limit(limit + 1),
    );
    const page = rows.slice(0, limit);
    // The two factor flag lives in auth.user, which only the auth login reads (ADR
    // 0005): one query for this page's ids, after the tenant transaction.
    const ids = page.map((r) => r.id);
    const mfa =
      ids.length === 0
        ? []
        : await this.db.authDb
            .select({ id: s.authUser.id, enabled: s.authUser.twoFactorEnabled })
            .from(s.authUser)
            .where(inArray(s.authUser.id, ids));
    const enabled = new Set(mfa.filter((m) => m.enabled).map((m) => m.id));
    return {
      items: page.map(({ at: _, ...r }) => ({ ...r, mfaEnabled: enabled.has(r.id) })),
      nextCursor: rows.length > limit ? encodeCursor(page.at(-1)!.at, page.at(-1)!.id) : null,
    };
  }

  @Post(":id/two-factor/reset")
  @Can("users.reset_two_factor")
  @HttpCode(200)
  async resetTwoFactor(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    await this.invites.resetTwoFactor({ userId: auth.userId, scope: auth.scope }, id);
    return { reset: true };
  }
}
