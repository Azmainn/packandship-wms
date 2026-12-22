import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { Client, escapeLiteral } from "pg";
import { APP_ROLE, AUTH_ROLE, RELAY_ROLE } from "./database";

export interface RolePasswords {
  appPassword: string;
  relayPassword: string;
  authPassword: string;
}

/**
 * What Postgres itself stores for a password (SCRAM-SHA-256, RFC 5803), made here so the
 * password never leaves this process. It must be plain ASCII (`rolePasswordSchema`).
 */
function scramVerifier(password: string): string {
  const iterations = 4096; // Postgres's own default
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const hmac = (text: string) => createHmac("sha256", salted).update(text).digest();
  const storedKey = createHash("sha256").update(hmac("Client Key")).digest("base64");
  const serverKey = hmac("Server Key").toString("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey}:${serverKey}`;
}

/**
 * Turns on LOGIN for `pns_app`, `pns_relay` and `pns_auth` and sets their passwords
 * (spec 0003, ADR 0005). Run as the migrator after `db:migrate`, which creates the
 * roles. Safe to run again. Postgres gets only the verifier: it writes the text of a
 * failing statement to its log.
 */
export async function setupRoles(migratorUrl: string, passwords: RolePasswords): Promise<void> {
  const client = new Client({ connectionString: migratorUrl, application_name: "pns-roles" });
  await client.connect();
  try {
    const logins = [
      [APP_ROLE, passwords.appPassword],
      [RELAY_ROLE, passwords.relayPassword],
      [AUTH_ROLE, passwords.authPassword],
    ] as const;
    const { rows } = await client.query<{ rolname: string }>(
      "select rolname from pg_roles where rolname = any($1)",
      [logins.map(([role]) => role)],
    );
    const missing = logins
      .map(([role]) => role)
      .filter((r) => !rows.some((row) => row.rolname === r));
    if (missing.length > 0) {
      throw new Error(`Roles missing: ${missing.join(", ")}. Run db:migrate first.`);
    }
    // ALTER ROLE takes no bind parameters, hence the escaped literal.
    for (const [role, password] of logins) {
      await client.query(
        `ALTER ROLE ${role} LOGIN PASSWORD ${escapeLiteral(scramVerifier(password))}`,
      );
    }
    await repairAuthFunctionOwner(client);
  } finally {
    await client.end();
  }
}

/** `url` with its login swapped for `role` and `password`, same host and database. */
export function urlForRole(url: string, role: string, password: string): string {
  // Node's own error carries the whole URL, password included, and would be printed.
  if (!URL.canParse(url)) throw new Error("the database owner's URL is not a valid URL");
  const u = new URL(url);
  u.username = role;
  // Encoded here: the URL setter leaves `%41` as it is, and pg would read it as `A`.
  u.password = encodeURIComponent(password);
  return u.toString();
}

/** The four functions migration 0006 hands to `pns_auth_fn` (ADR 0005). */
const AUTH_FUNCTIONS = [
  "app.auth_create_invited_user(uuid)",
  "app.auth_set_invited_name(uuid)",
  "app.auth_set_credential(uuid, text)",
  "app.auth_reset_credentials(uuid)",
] as const;

/**
 * Gives the four auth functions back to `pns_auth_fn` when something else owns them.
 * A restore with `pg_restore --no-owner` (the backup runbook) hands every object to
 * the restoring login, which row level security does not bind. `runMigrations` calls
 * this first, because a migration may replace these functions as `pns_auth_fn`, and
 * `db:roles` calls it too, so the next deploy puts it right. Does nothing when the
 * owner is already right, or before migration 0006.
 */
export async function repairAuthFunctionOwner(client: Client): Promise<void> {
  const { rows } = await client.query<{ fn: string }>(
    `select p.oid::regprocedure::text as fn
       from pg_proc p
      where p.pronamespace = to_regnamespace('app') and p.proname like 'auth\\_%'
        and pg_get_userbyid(p.proowner) <> 'pns_auth_fn'`,
  );
  if (rows.length === 0) return;
  await client.query("begin");
  try {
    // As in migration 0006: CREATE on schema app is lent only for the hand over.
    await client.query("grant create on schema app to pns_auth_fn");
    for (const fn of AUTH_FUNCTIONS) {
      await client.query(`alter function ${fn} owner to pns_auth_fn`);
    }
    await client.query("revoke create on schema app from pns_auth_fn");
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
}
