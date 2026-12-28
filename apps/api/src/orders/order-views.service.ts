import { Inject, Injectable } from "@nestjs/common";
import { type Database, schema as s } from "@pns/db";
import {
  type SAVED_VIEW_SURFACES,
  type SavedViewEdit,
  type SavedViewInput,
  savedViewListSchema,
  savedViewResultSchema,
  SAVED_VIEWS_MAX,
} from "@pns/shared";
import { and, count, eq, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";

const SURFACE: (typeof SAVED_VIEW_SURFACES)[number] = "orders";

const viewNotFound = () => new ApiError(404, "NOT_FOUND", "View not found");

const columns = {
  id: s.savedViews.id,
  name: s.savedViews.name,
  params: s.savedViews.params,
  updatedAt: s.savedViews.updatedAt,
};
const toView = <R extends { updatedAt: Date }>(row: R) => ({
  ...row,
  updatedAt: row.updatedAt.toISOString(),
});

/** The caller's own views. Row level security says the same; both must hold. */
const own = (actor: RequestAuth, id?: string) =>
  and(
    eq(s.savedViews.orgId, actor.orgId),
    eq(s.savedViews.userId, actor.userId),
    eq(s.savedViews.surface, SURFACE),
    id === undefined ? undefined : eq(s.savedViews.id, id),
  );

/** A name this person already uses, in any letter case: the database decides. */
function nameTaken(error: unknown): unknown {
  const pg = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
  return pg?.code === "23505" && pg.constraint === "saved_views_user_surface_name_key"
    ? new ApiError(409, "VIEW_NAME_TAKEN", "You already have a view with this name")
    : error;
}

/**
 * Saved views (spec 0020 AC-17, AC-18): a person's own named filters. A preference, not a
 * business record, so no audit row and no event. The ids in a view are not checked: they only
 * filter a list that decides itself what the caller may see.
 */
@Injectable()
export class OrderViewsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(actor: RequestAuth) {
    const rows = await this.db.withScope(actor.scope, (tx) =>
      tx
        .select(columns)
        .from(s.savedViews)
        .where(own(actor))
        .orderBy(sql`lower(${s.savedViews.name})`, s.savedViews.id),
    );
    return savedViewListSchema.parse({ items: rows.map(toView) });
  }

  async create(actor: RequestAuth, { name, params }: SavedViewInput) {
    const row = await this.db
      .withScope(actor.scope, async (tx) => {
        // One save of a person at a time, or two at once would both see room for one more.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`saved_views|${actor.userId}`}, 0))`,
        );
        const [held] = await tx.select({ n: count() }).from(s.savedViews).where(own(actor));
        if (held!.n >= SAVED_VIEWS_MAX) {
          throw new ApiError(
            409,
            "VIEW_LIMIT_REACHED",
            `You have ${SAVED_VIEWS_MAX} views. Delete one first.`,
          );
        }
        const [saved] = await tx
          .insert(s.savedViews)
          .values({ orgId: actor.orgId, userId: actor.userId, surface: SURFACE, name, params })
          .returning(columns);
        return saved!;
      })
      .catch((error: unknown) => {
        throw nameTaken(error);
      });
    return savedViewResultSchema.parse({ view: toView(row) });
  }

  async change(actor: RequestAuth, id: string, edit: SavedViewEdit) {
    const [row] = await this.db
      .withScope(actor.scope, (tx) =>
        tx.update(s.savedViews).set(edit).where(own(actor, id)).returning(columns),
      )
      .catch((error: unknown) => {
        throw nameTaken(error);
      });
    if (!row) throw viewNotFound();
    return savedViewResultSchema.parse({ view: toView(row) });
  }

  async remove(actor: RequestAuth, id: string): Promise<void> {
    const gone = await this.db.withScope(actor.scope, (tx) =>
      tx.delete(s.savedViews).where(own(actor, id)).returning({ id: s.savedViews.id }),
    );
    if (gone.length === 0) throw viewNotFound();
  }
}
