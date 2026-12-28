import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  recordAudit,
  schema as s,
  type Database,
  type TenantScope,
  type Tx,
  withBootstrapScope,
} from "@pns/db";
import {
  can,
  type ManagedUser,
  mayChangeUsers,
  refuseUserCommand,
  type Role,
  type UserCommand,
  type UserRefusal,
} from "@pns/domain";
import {
  userListSchema,
  userSchema,
  type User,
  type UserChangeInput,
  type UserList,
} from "@pns/shared";
import { and, asc, desc, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
import { auditClientId } from "../invites/invite-rules";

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

/** The columns of a `User`, but for the two factor flag, which lives in the auth schema. */
const userColumns = {
  id: s.users.id,
  name: s.users.name,
  email: s.users.email,
  role: s.users.role,
  status: s.users.status,
};

type UserRow = Omit<User, "mfaEnabled">;
interface Grant {
  clientIds: string[];
  warehouseIds: string[];
}

const notAllowed = () => new ApiError(403, "FORBIDDEN", "Not allowed");

/** What each refusal of `refuseUserCommand` answers. Out of reach is a 404, as if missing. */
function refusalError(refusal: UserRefusal, status: ManagedUser["status"] | undefined): ApiError {
  const { code } = refusal;
  switch (code) {
    case "NOT_ALLOWED":
      return notAllowed();
    case "NOT_FOUND":
      return new ApiError(404, "NOT_FOUND", "User not found");
    case "CANNOT_CHANGE_SELF":
      return new ApiError(409, code, "You can't do this to your own account");
    case "USER_NOT_ACTIVE":
      return new ApiError(
        409,
        code,
        status === "invited" ? "Revoke the invite instead" : "This account is already deactivated",
      );
    case "USER_NOT_DISABLED":
      return new ApiError(409, code, "This account is already active");
    case "LAST_ADMIN":
      return new ApiError(
        409,
        code,
        "This is the last active admin. Make someone else admin first",
      );
    case "ROLE_KIND_CHANGE":
      return new ApiError(422, code, "Staff can't become client users, or the reverse", {
        field: "role",
      });
    case "SCOPE_INVALID":
      return new ApiError(422, code, "This role needs different clients or warehouses", {
        field: refusal.field,
      });
  }
}

/** Each person's clients and warehouses. */
async function readGrants(tx: Tx, userIds: readonly string[]): Promise<Map<string, Grant>> {
  const grants = new Map<string, Grant>(
    userIds.map((id) => [id, { clientIds: [], warehouseIds: [] }]),
  );
  if (userIds.length === 0) return grants;
  const rows = await tx
    .select({
      userId: s.userScopes.userId,
      clientId: s.userScopes.clientId,
      warehouseId: s.userScopes.warehouseId,
    })
    .from(s.userScopes)
    .where(inArray(s.userScopes.userId, [...userIds]))
    .orderBy(asc(s.userScopes.id));
  for (const r of rows) {
    if (r.clientId) grants.get(r.userId)!.clientIds.push(r.clientId);
    if (r.warehouseId) grants.get(r.userId)!.warehouseIds.push(r.warehouseId);
  }
  return grants;
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/** Refuses a client or warehouse that isn't the org's, and an archived client. */
async function assertGrantable(tx: Tx, grant: Grant, clients: readonly ClientRow[]): Promise<void> {
  const unknown = (field: keyof Grant) =>
    new ApiError(422, "SCOPE_INVALID", "Unknown client or warehouse", { field });
  if (clients.length !== grant.clientIds.length) throw unknown("clientIds");
  if (clients.some((c) => c.status === "archived" || c.archivedAt !== null))
    throw new ApiError(422, "CLIENT_ARCHIVED", "This client is archived", { field: "clientIds" });
  if (grant.warehouseIds.length > 0) {
    const found = await tx.$count(s.warehouses, inArray(s.warehouses.id, grant.warehouseIds));
    if (found !== grant.warehouseIds.length) throw unknown("warehouseIds");
  }
}

interface ClientRow {
  status: string;
  archivedAt: Date | null;
}

/**
 * Users of the org: the list (spec 0005) and the commands of spec 0024. Who may do what to
 * whom is decided by `refuseUserCommand` in the domain; this loads the people under a lock
 * and saves. A change applies from the person's next request, because the session guard reads
 * the status, role and access every time; no auth table is written here.
 */
@Injectable()
export class UsersService {
  readonly #log = new Logger("Users");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(auth: RequestAuth, cursor: string | undefined, limit: number): Promise<UserList> {
    const { page, nextCursor } = await this.db.withScope(auth.scope, async (tx) => {
      const rows = await tx
        .select({ ...userColumns, at: exactTime(s.users.createdAt) })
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
        .limit(limit + 1);
      const { page, nextCursor } = toPage(rows, limit);
      return { page: await this.#withAccess(tx, auth, page), nextCursor };
    });
    return userListSchema.parse({ items: await this.#withTwoFactor(page), nextCursor });
  }

  /** `POST /users/:id/deactivate`: they are signed out at their next request (AC-2). */
  deactivate(auth: RequestAuth, id: string): Promise<User> {
    return this.#command(auth, id, { type: "deactivate" });
  }

  /** `POST /users/:id/reactivate`: their old password and second factor work again (AC-3). */
  reactivate(auth: RequestAuth, id: string): Promise<User> {
    return this.#command(auth, id, { type: "reactivate" });
  }

  /** Only staff change a role or access, so a client admin hears 403 before anything is read. */
  assertMayChange(auth: RequestAuth): void {
    if (!mayChangeUsers(auth.role)) throw notAllowed();
  }

  /** `PATCH /users/:id` (AC-5): the role and the whole access in one save. */
  change(auth: RequestAuth, id: string, input: UserChangeInput): Promise<User> {
    const lower = (ids: string[]) => [...new Set(ids.map((x) => x.toLowerCase()))];
    return this.#command(auth, id, {
      type: "change",
      role: input.role,
      grant: {
        clientIds: lower(input.clientIds),
        warehouseIds: lower(input.warehouseIds),
      },
    });
  }

  async #command(auth: RequestAuth, rawId: string, command: UserCommand): Promise<User> {
    const { orgId } = auth.scope;
    // Postgres writes ids in small letters, and they are compared as text below.
    const id = rawId.toLowerCase();
    const archived = await this.#ownArchivedClients(auth);
    const scope = this.#commandScope(auth, archived);
    const saved = await this.db.withScope(scope, async (tx) => {
      const grant =
        command.type === "change"
          ? {
              clientIds: [...command.grant.clientIds],
              warehouseIds: [...command.grant.warehouseIds],
            }
          : null;
      // The share lock keeps the named clients unarchived until we commit. A client command
      // locks its client and then writes an audit row, which checks its actor's user row: the
      // lock on people lets that check pass, so the two never wait for each other in a circle.
      const clients =
        grant && grant.clientIds.length > 0
          ? await tx
              .select({ status: s.clients.status, archivedAt: s.clients.archivedAt })
              .from(s.clients)
              .where(inArray(s.clients.id, grant.clientIds))
              .orderBy(asc(s.clients.id))
              .for("share")
          : [];
      const people = await this.#lockPeople(tx, auth, id);
      const target = people.find((p) => p.id === id);
      const grants = await readGrants(tx, target ? [id] : []);
      const before = grants.get(id) ?? { clientIds: [], warehouseIds: [] };
      const caller = await this.#readCaller(tx, auth, people);
      const refusal = refuseUserCommand(
        command,
        { id: auth.userId, role: auth.role, ...caller.reach },
        target && { id, role: target.role, status: target.status, ...before },
        people.filter((p) => p.role === "admin" && p.status === "active").length,
      );
      // The last admin first: of two admins who deactivate each other the slower one is told so.
      if (refusal?.code !== "LAST_ADMIN") {
        if (caller.status !== "active")
          throw new ApiError(401, "UNAUTHENTICATED", "Sign in to continue");
        if (caller.role !== auth.role) throw notAllowed();
      }
      if (refusal) throw refusalError(refusal, target?.status);

      const row = target!;
      const audit = {
        orgId,
        // The client when the person has exactly one, as for their invite.
        clientId: auditClientId(before.clientIds),
        targetId: id,
      };
      if (command.type !== "change") {
        const status = command.type === "deactivate" ? ("disabled" as const) : ("active" as const);
        await tx.update(s.users).set({ status }).where(eq(s.users.id, id));
        await recordAudit(tx, {
          ...audit,
          action: command.type === "deactivate" ? "user.deactivated" : "user.reactivated",
          changedFields: ["status"],
        });
        row.status = status;
      } else {
        const after = grant!;
        await assertGrantable(tx, after, clients);
        if (command.role !== row.role) {
          await tx.update(s.users).set({ role: command.role }).where(eq(s.users.id, id));
          await recordAudit(tx, {
            ...audit,
            action: "user.role_changed",
            changedFields: ["role"],
            details: { from: row.role, to: command.role },
          });
          row.role = command.role;
        }
        await this.#saveGrant(tx, audit, before, after);
      }
      const [user] = await this.#withAccess(tx, auth, [
        { id: row.id, name: row.name, email: row.email, role: row.role, status: row.status },
      ]);
      return user!;
    });
    this.#log.log({ event: `user.${command.type}`, orgId, userId: id, by: auth.userId });
    const [user] = await this.#withTwoFactor([saved]);
    return userSchema.parse(user);
  }

  /** Adds and takes away only what differs; the same access again writes nothing. */
  async #saveGrant(
    tx: Tx,
    audit: { orgId: string; clientId: string | null; targetId: string },
    before: Grant,
    after: Grant,
  ): Promise<void> {
    if (
      sameIds(before.clientIds, after.clientIds) &&
      sameIds(before.warehouseIds, after.warehouseIds)
    )
      return;
    const { orgId, targetId: userId } = audit;
    const gone = [
      ...before.clientIds
        .filter((c) => !after.clientIds.includes(c))
        .map((c) => eq(s.userScopes.clientId, c)),
      ...before.warehouseIds
        .filter((w) => !after.warehouseIds.includes(w))
        .map((w) => eq(s.userScopes.warehouseId, w)),
    ];
    if (gone.length > 0)
      await tx.delete(s.userScopes).where(and(eq(s.userScopes.userId, userId), or(...gone)));
    const added = [
      ...after.clientIds
        .filter((c) => !before.clientIds.includes(c))
        .map((clientId) => ({ orgId, userId, clientId, warehouseId: null })),
      ...after.warehouseIds
        .filter((w) => !before.warehouseIds.includes(w))
        .map((warehouseId) => ({ orgId, userId, clientId: null, warehouseId })),
    ];
    if (added.length > 0) await tx.insert(s.userScopes).values(added);
    await recordAudit(tx, {
      ...audit,
      action: "user.scopes_changed",
      changedFields: ["user_scopes"],
      details: {
        clientCount: after.clientIds.length,
        warehouseCount: after.warehouseIds.length,
        clientCountBefore: before.clientIds.length,
        warehouseCountBefore: before.warehouseIds.length,
      },
    });
  }

  /**
   * The target, the caller and, for staff, every active admin, locked in one order: two
   * commands that could take away the last admin run one after the other. Under a client
   * scope row level security leaves out whom the caller may not write. "No key update" is
   * enough for that, and an invite accept or a two factor reset waits for it too; the full
   * lock would also hold up every audit row these people cause, and could deadlock with it.
   */
  #lockPeople(tx: Tx, auth: RequestAuth, id: string) {
    return tx
      .select(userColumns)
      .from(s.users)
      .where(
        or(
          inArray(s.users.id, [id, auth.userId]),
          auth.scope.clientIds === "all"
            ? and(eq(s.users.role, "admin"), eq(s.users.status, "active"))
            : undefined,
        ),
      )
      .orderBy(asc(s.users.id))
      .for("no key update");
  }

  /**
   * The caller as they are now: the guard saw them before we waited for the lock. Their status,
   * role and, unless they have every client, the clients they still hold, each live or archived
   * now. Only clients inside this transaction's scope can be read, so it never grows.
   */
  async #readCaller(
    tx: Tx,
    auth: RequestAuth,
    locked: readonly { id: string; role: Role; status: User["status"] }[],
  ) {
    // Someone given a client since the guard ran is outside their own old scope: that hides
    // their row from a locking read, not from a plain one.
    const row =
      locked.find((p) => p.id === auth.userId) ??
      (await tx.select(userColumns).from(s.users).where(eq(s.users.id, auth.userId)))[0];
    const none: string[] = [];
    if (auth.scope.clientIds === "all")
      return {
        status: row?.status,
        role: row?.role,
        reach: { clientIds: "all" as const, archivedClientIds: none },
      };
    const own = await tx
      .select({ id: s.clients.id, status: s.clients.status, archivedAt: s.clients.archivedAt })
      .from(s.userScopes)
      .innerJoin(s.clients, eq(s.clients.id, s.userScopes.clientId))
      .where(eq(s.userScopes.userId, auth.userId));
    const isArchived = (c: ClientRow) => c.status === "archived" || c.archivedAt !== null;
    return {
      status: row?.status,
      role: row?.role,
      reach: {
        clientIds: own.filter((c) => !isArchived(c)).map((c) => c.id),
        archivedClientIds: own.filter(isArchived).map((c) => c.id),
      },
    };
  }

  /**
   * The caller's own clients that are archived, from their own scope rows. None for staff.
   * `resolveScope` left them out of the caller's scope, and under that scope the clients
   * themselves can't be read: so this one query runs org wide, as `resolveScope` does.
   */
  async #ownArchivedClients(auth: RequestAuth): Promise<string[]> {
    if (auth.scope.clientIds === "all") return [];
    return withBootstrapScope(this.db, auth.scope.orgId, async (tx) => {
      const rows = await tx
        .select({ id: s.clients.id })
        .from(s.userScopes)
        .innerJoin(s.clients, eq(s.clients.id, s.userScopes.clientId))
        .where(
          and(
            eq(s.userScopes.userId, auth.userId),
            or(eq(s.clients.status, "archived"), isNotNull(s.clients.archivedAt)),
          ),
        );
      return rows.map((r) => r.id);
    });
  }

  /**
   * Row level security refuses to write a user who holds any client outside the scope. The
   * list shows a colleague who also holds an archived client of the caller's own (spec 0015),
   * so deactivate and reactivate, and nothing else, run with those clients added.
   */
  #commandScope(auth: RequestAuth, archived: readonly string[]): TenantScope {
    const { clientIds } = auth.scope;
    if (clientIds === "all" || archived.length === 0) return auth.scope;
    return { ...auth.scope, clientIds: [...new Set([...clientIds, ...archived])] };
  }

  /** Adds each person's access, only for a caller with every client who manages users. */
  async #withAccess(tx: Tx, auth: RequestAuth, users: readonly UserRow[]): Promise<UserRow[]> {
    if (auth.scope.clientIds !== "all" || !can(auth.role, "users.manage")) return [...users];
    const grants = await readGrants(
      tx,
      users.map((u) => u.id),
    );
    return users.map((u) => ({ ...u, ...grants.get(u.id) }));
  }

  /**
   * The two factor flag lives in auth.user, which only the auth login reads (ADR 0005):
   * one query for these people, after the tenant transaction.
   */
  async #withTwoFactor(users: readonly UserRow[]): Promise<User[]> {
    if (users.length === 0) return [];
    const rows = await this.db.authDb
      .select({ id: s.authUser.id, enabled: s.authUser.twoFactorEnabled })
      .from(s.authUser)
      .where(
        inArray(
          s.authUser.id,
          users.map((u) => u.id),
        ),
      );
    const enabled = new Set(rows.filter((r) => r.enabled).map((r) => r.id));
    return users.map((u) => ({ ...u, mfaEnabled: enabled.has(u.id) }));
  }
}
