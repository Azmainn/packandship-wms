import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "@pns/db";

export const LOCKOUT_FAILURES = 5;
export const LOCKOUT_WINDOW = "15 minutes";

/**
 * Per email lockout (AC-8). Five failed sign in steps within 15 minutes of the first
 * lock the email until 15 minutes after the fifth. Keyed by an HMAC of the submitted
 * email, so unknown emails count the same and no plain email is stored.
 */
export class Lockout {
  constructor(
    private readonly db: Db,
    private readonly secret: string,
  ) {}

  keyFor(email: string): string {
    return createHmac("sha256", this.secret)
      .update(`lockout:${email.trim().toLowerCase()}`)
      .digest("hex");
  }

  async isLocked(email: string): Promise<boolean> {
    const { rows } = await this.db.execute<{ locked: boolean }>(
      sql`select locked_until > now() as locked from auth.sign_in_lockouts where email_key = ${this.keyFor(email)}`,
    );
    return rows[0]?.locked === true;
  }

  /** Counts one failure in a single atomic upsert; a stale window restarts at 1. */
  async recordFailure(email: string): Promise<{ failures: number; locked: boolean }> {
    const { rows } = await this.db.execute<{ failures: number; locked: boolean }>(sql`
      insert into auth.sign_in_lockouts as s (email_key, failures, window_started_at)
      values (${this.keyFor(email)}, 1, now())
      on conflict (email_key) do update set
        failures = case when s.window_started_at <= now() - ${LOCKOUT_WINDOW}::interval
                        then 1 else s.failures + 1 end,
        window_started_at = case when s.window_started_at <= now() - ${LOCKOUT_WINDOW}::interval
                                 then now() else s.window_started_at end,
        locked_until = case
          when s.window_started_at <= now() - ${LOCKOUT_WINDOW}::interval then null
          when s.failures + 1 >= ${LOCKOUT_FAILURES} then now() + ${LOCKOUT_WINDOW}::interval
          else s.locked_until end
      returning failures, coalesce(locked_until > now(), false) as locked`);
    return rows[0] ?? { failures: 1, locked: false };
  }

  /** Only a fully completed sign in clears the count. */
  async clear(email: string): Promise<void> {
    await this.db.execute(
      sql`delete from auth.sign_in_lockouts where email_key = ${this.keyFor(email)}`,
    );
  }
}
