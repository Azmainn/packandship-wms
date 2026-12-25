import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { TenantScope, Tx } from "./database";
import { clients, userScopes, users } from "./schema";

/** Thrown when `resolveScope` can't find the user in the transaction's org. */
export class UnknownUserError extends Error {
  constructor() {
    super("User not found in this organization");
    this.name = "UnknownUserError";
  }
}

/**
 * Builds a user's scope from our tables (spec 0003, AC-6). Call it inside
 * `withBootstrapScope` for the org the session names, so every client of the org
 * is readable here; the scope it returns is what the request then runs under.
 *
 * - `admin`, `finance`: every client of the org.
 * - `supervisor`, `operator`: the clients of the warehouses in their scopes.
 * - `client_admin`, `client_viewer`: exactly the clients granted to them, without an
 *   archived one (spec 0015 AC-7): its users lose access from their next request and get
 *   it back after a restore. Staff keep archived clients, to read their history.
 * - not `active`, or no scopes: no clients.
 */
export async function resolveScope(tx: Tx, userId: string): Promise<TenantScope> {
  z.uuid().parse(userId);
  const [user] = await tx
    .select({ orgId: users.orgId, role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) throw new UnknownUserError();

  const scope = (clientIds: TenantScope["clientIds"]): TenantScope => ({
    orgId: user.orgId,
    clientIds,
    userId,
  });
  if (user.status !== "active") return scope([]);

  switch (user.role) {
    case "admin":
    case "finance":
      return scope("all");
    case "supervisor":
    case "operator": {
      const rows = await tx
        .selectDistinct({ id: clients.id })
        .from(clients)
        .innerJoin(userScopes, eq(userScopes.warehouseId, clients.warehouseId))
        .where(and(eq(userScopes.userId, userId), eq(clients.orgId, user.orgId)))
        .orderBy(asc(clients.id));
      return scope(rows.map((r) => r.id));
    }
    case "client_admin":
    case "client_viewer": {
      const rows = await tx
        .select({ id: clients.id })
        .from(userScopes)
        .innerJoin(
          clients,
          and(eq(clients.id, userScopes.clientId), eq(clients.orgId, userScopes.orgId)),
        )
        .where(
          and(
            eq(userScopes.userId, userId),
            isNull(clients.archivedAt),
            ne(clients.status, "archived"),
          ),
        )
        .orderBy(asc(clients.id));
      return scope(rows.map((r) => r.id));
    }
  }
}
