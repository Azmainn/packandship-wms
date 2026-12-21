import { sql } from "drizzle-orm";
import type { Db } from "@pns/db";

/**
 * A fixed window counter per key in Better Auth's `auth.rate_limit` table, for our
 * own public routes (invite preview and accept: 10 per 15 minutes per IP).
 * Returns false once the window's budget is spent.
 */
export async function takeRateLimit(
  db: Db,
  key: string,
  max: number,
  windowMs: number,
): Promise<boolean> {
  const now = Date.now();
  const { rows } = await db.execute<{ count: number }>(sql`
    insert into auth.rate_limit as r (key, count, last_request) values (${key}, 1, ${now})
    on conflict (key) do update set
      count = case when r.last_request <= ${now - windowMs} then 1 else r.count + 1 end,
      last_request = case when r.last_request <= ${now - windowMs} then ${now} else r.last_request end
    returning count`);
  return (rows[0]?.count ?? 1) <= max;
}
