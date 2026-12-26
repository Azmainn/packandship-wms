import { Inject, Injectable } from "@nestjs/common";
import { schema as s, type Database } from "@pns/db";
import { userListSchema, type UserList } from "@pns/shared";
import { and, desc, inArray, type SQL, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { DATABASE } from "../infra.module";

/**
 * For a caller limited to some clients: users with at least one client scope, all of
 * them inside the caller's clients, and no warehouse scope (spec 0005 AC-7). Applied
 * in SQL before paging, so pages are never short. An archived client is no longer in the
 * caller's scope but still in their own scope rows: a person who holds it next to a client
 * in scope stays listed (spec 0015). The same rule as `app.invite_clients_visible`.
 */
function withinClients(callerId: string, clientIds: readonly string[]): SQL {
  const inScope = sql`us.client_id = any(${`{${clientIds.join(",")}}`}::uuid[])`;
  return sql`exists (select 1 from ${s.userScopes} us where us.user_id = ${s.users.id} and ${inScope})
    and not exists (select 1 from ${s.userScopes} us where us.user_id = ${s.users.id}
                    and (us.client_id is null
                         or not (${inScope}
                                 or us.client_id in (select own.client_id from ${s.userScopes} own
                                                      where own.user_id = ${callerId}
                                                        and own.client_id is not null))))`;
}

/** Users of the org (spec 0005): admins see all, client admins their clients' users. */
@Injectable()
export class UsersService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(auth: RequestAuth, cursor: string | undefined, limit: number): Promise<UserList> {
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
            auth.scope.clientIds === "all"
              ? undefined
              : withinClients(auth.userId, auth.scope.clientIds),
          ),
        )
        .orderBy(desc(s.users.createdAt), desc(s.users.id))
        .limit(limit + 1),
    );
    const { page, nextCursor } = toPage(rows, limit);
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
    return userListSchema.parse({
      items: page.map(({ at: _, ...r }) => ({ ...r, mfaEnabled: enabled.has(r.id) })),
      nextCursor,
    });
  }
}
