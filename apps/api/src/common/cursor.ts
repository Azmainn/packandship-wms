import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { ApiError } from "./errors";

/**
 * Keyset paging cursors, for lists that are newest first or oldest first. The cursor carries the row's
 * `created_at` at full Postgres precision (microseconds) plus its id, so rows that
 * share a timestamp are neither skipped nor repeated.
 */
const cursorSchema = z.tuple([z.string().min(1).max(40), z.uuid()]);

export const pageQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify([createdAt, id])).toString("base64url");
}

// Postgres `timestamptz::text` (or ISO): date, time, up to 6 fraction digits, offset.
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

/** True for a real calendar timestamp; JavaScript would roll 2026-02-30 over, Postgres refuses it. */
function isExactTimestamp(text: string): boolean {
  const m = TIMESTAMP.exec(text);
  if (!m) return false;
  const [y, mo, d, h, mi, sec] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, sec));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d &&
    date.getUTCHours() === h &&
    date.getUTCMinutes() === mi &&
    date.getUTCSeconds() === sec
  );
}

export function decodeCursor(cursor: string): [string, string] {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    if (parsed.success && isExactTimestamp(parsed.data[0])) return parsed.data;
  } catch {
    // fall through
  }
  throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
    issues: [{ path: "cursor", code: "invalid_cursor" }],
  });
}

/** `created_at` as exact text, for the next cursor. */
export const exactTime = (createdAt: AnyColumn) => sql<string>`${createdAt}::text`;

export type PageDirection = "asc" | "desc";

/** Rows strictly after the cursor when both columns run in `direction`. */
export function afterCursor(
  createdAt: AnyColumn,
  id: AnyColumn,
  cursor?: string,
  direction: PageDirection = "desc",
): SQL | undefined {
  if (!cursor) return undefined;
  const [at, rowId] = decodeCursor(cursor);
  const after = direction === "asc" ? sql`>` : sql`<`;
  return sql`(${createdAt}, ${id}) ${after} (${at}::timestamptz, ${rowId}::uuid)`;
}

/**
 * One page from `limit + 1` rows, each with its `exactTime` as `at`: the extra row only
 * says that there is more.
 */
export function toPage<R extends { id: string; at: string }>(rows: R[], limit: number) {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    nextCursor: rows.length > limit && last ? encodeCursor(last.at, last.id) : null,
  };
}
