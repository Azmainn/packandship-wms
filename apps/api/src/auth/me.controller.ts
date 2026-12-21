import { Controller, Get, Inject } from "@nestjs/common";
import { schema as s, type Database } from "@pns/db";
import { ME_CONTEXT_MAX_CLIENTS, meContextSchema, type MeContext } from "@pns/shared";
import { and, asc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { DATABASE } from "../infra.module";
import { permissionsFor, visibilityFor } from "@pns/domain";
import { AllowWithoutMfa, Can } from "./decorators";
import { CurrentAuth, type RequestAuth } from "./request-auth";

/** `GET /api/v1/me`: who is signed in. Allowed before two factor setup (AC-5). */
@Controller("v1/me")
export class MeController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get()
  @Can("me.read")
  @AllowWithoutMfa()
  async me(@CurrentAuth() auth: RequestAuth) {
    const user = await this.db.withScope(auth.scope, async (tx) => {
      const [row] = await tx
        .select({ email: s.users.email, name: s.users.name })
        .from(s.users)
        .where(eq(s.users.id, auth.userId));
      return row;
    });
    return {
      id: auth.userId,
      email: user?.email ?? null,
      name: user?.name ?? null,
      role: auth.role,
      orgId: auth.orgId,
      clientIds: auth.scope.clientIds,
      mfa: auth.mfa,
      // What the web may show (spec 0005 AC-8); the server still checks every call.
      permissions: permissionsFor(auth.role),
      visibility: visibilityFor(auth.role),
    };
  }

  /**
   * `GET /api/v1/me/context` (spec 0008 AC-18, AC-19): the clients and warehouses the
   * caller may see, for the client switcher. Runs in the caller's scope, so row level
   * security picks the clients. Never reads the `pns_client` cookie or any request
   * input. A read: no audit row, no event.
   */
  @Get("context")
  @Can("clients.read")
  async context(@CurrentAuth() auth: RequestAuth): Promise<MeContext> {
    const result = await this.db.withScope(auth.scope, async (tx) => {
      // Archived means either mark (spec 0008 API surface): archived_at set or status archived.
      const clientRows = await tx
        .select({
          id: s.clients.id,
          code: s.clients.code,
          name: s.clients.name,
          warehouseId: s.clients.warehouseId,
        })
        .from(s.clients)
        .where(
          and(
            eq(s.clients.orgId, auth.orgId),
            isNull(s.clients.archivedAt),
            ne(s.clients.status, "archived"),
          ),
        )
        .orderBy(asc(s.clients.name), asc(s.clients.code), asc(s.clients.id))
        .limit(ME_CONTEXT_MAX_CLIENTS + 1);
      const shown = clientRows.slice(0, ME_CONTEXT_MAX_CLIENTS);
      const clients = shown.map(({ id, code, name }) => ({ id, code, name }));

      const liveWarehouse = and(
        eq(s.warehouses.orgId, auth.orgId),
        isNull(s.warehouses.archivedAt),
        ne(s.warehouses.status, "archived"),
      );
      const columns = { id: s.warehouses.id, code: s.warehouses.code, name: s.warehouses.name };

      const listWarehouses = (ids: string[]) =>
        ids.length === 0
          ? Promise.resolve([])
          : tx
              .select(columns)
              .from(s.warehouses)
              .where(and(liveWarehouse, inArray(s.warehouses.id, ids)))
              .orderBy(asc(s.warehouses.code), asc(s.warehouses.id));

      let warehouses: { id: string; code: string; name: string }[];
      if (auth.scope.clientIds === "all") {
        warehouses = await tx
          .select(columns)
          .from(s.warehouses)
          .where(liveWarehouse)
          .orderBy(asc(s.warehouses.code), asc(s.warehouses.id));
      } else {
        // The caller's own warehouse scopes, so a warehouse with no clients still shows.
        const scoped = await tx
          .select({ warehouseId: s.userScopes.warehouseId })
          .from(s.userScopes)
          .where(and(eq(s.userScopes.userId, auth.userId), isNotNull(s.userScopes.warehouseId)));
        const scopedIds = scoped.flatMap((r) => (r.warehouseId ? [r.warehouseId] : []));
        if (scopedIds.length > 0) {
          warehouses = await listWarehouses(scopedIds);
        } else {
          // No warehouse scopes (client roles): the warehouses of the clients returned.
          warehouses = await listWarehouses([...new Set(shown.map((c) => c.warehouseId))]);
        }
      }
      return {
        clients,
        clientsTruncated: clientRows.length > ME_CONTEXT_MAX_CLIENTS,
        warehouses,
      };
    });
    return meContextSchema.parse(result);
  }
}
