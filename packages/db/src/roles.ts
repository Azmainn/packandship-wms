import { Client, escapeLiteral } from "pg";
import { APP_ROLE, AUTH_ROLE, RELAY_ROLE } from "./database";

export interface RolePasswords {
  appPassword: string;
  relayPassword: string;
  authPassword: string;
}

/**
 * Turns on LOGIN for `pns_app`, `pns_relay` and `pns_auth` and sets their passwords
 * (spec 0003, ADR 0005). Run as the migrator after `db:migrate`, which creates the
 * roles. Safe to run again. The passwords are escaped with `escapeLiteral` and
 * never logged.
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
      await client.query(`ALTER ROLE ${role} LOGIN PASSWORD ${escapeLiteral(password)}`);
    }
  } finally {
    await client.end();
  }
}

/** `url` with its login swapped for `role` and `password`, same host and database. */
export function urlForRole(url: string, role: string, password: string): string {
  const u = new URL(url);
  u.username = role;
  u.password = password;
  return u.toString();
}
