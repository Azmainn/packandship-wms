import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { ApiError } from "./errors";

/**
 * Keyset paging cursors for newest first lists. The cursor carries the row's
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

export function decodeCursor(cursor: string): [string, string] {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    if (parsed.success && !Number.isNaN(Date.parse(parsed.data[0]))) return parsed.data;
  } catch {
    // fall through
  }
  throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
    issues: [{ path: "cursor", code: "invalid_cursor" }],
  });
}

/** `created_at` as exact text, for the next cursor. */
export const exactTime = (createdAt: AnyColumn) => sql<string>`${createdAt}::text`;

/** Rows strictly after the cursor in `created_at desc, id desc` order. */
export function afterCursor(createdAt: AnyColumn, id: AnyColumn, cursor?: string): SQL | undefined {
  if (!cursor) return undefined;
  const [at, rowId] = decodeCursor(cursor);
  return sql`(${createdAt}, ${id}) < (${at}::timestamptz, ${rowId}::uuid)`;
}
