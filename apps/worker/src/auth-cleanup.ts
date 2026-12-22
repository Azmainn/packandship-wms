/**
 * Daily auth sweep (spec 0004). Removes rows that can no longer do anything:
 * expired sessions (and any older than the 30 day hard cap), expired email and two
 * factor verifications, lockout windows idle for a day, and rate limit counters
 * idle for a day. Runs as `pns_auth` (ADR 0005), which reaches the `auth` schema
 * only; no business table is touched.
 */
const deletes = [
  "delete from auth.session where expires_at < now() or created_at < now() - interval '30 days'",
  "delete from auth.verification where expires_at < now()",
  `delete from auth.sign_in_lockouts
     where (locked_until is null or locked_until < now())
       and window_started_at < now() - interval '1 day'`,
  // last_request is milliseconds since the epoch (Better Auth's format).
  "delete from auth.rate_limit where last_request < (extract(epoch from now()) * 1000)::bigint - 86400000",
] as const;

export const AUTH_CLEANUP_STATEMENTS = deletes.map(
  (d) => `with gone as (${d} returning 1) select count(*)::int as n from gone`,
);

export interface SqlRunner {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Runs the sweep and returns how many rows each statement removed, in order. */
export async function runAuthCleanup(db: SqlRunner): Promise<number[]> {
  const removed: number[] = [];
  for (const sql of AUTH_CLEANUP_STATEMENTS) {
    const { rows } = await db.executeSql(sql);
    removed.push((rows[0] as { n: number } | undefined)?.n ?? 0);
  }
  return removed;
}
