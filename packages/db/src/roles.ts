import { Client, escapeLiteral } from "pg";
import { APP_ROLE, RELAY_ROLE } from "./database";

export interface RolePasswords {
  appPassword: string;
  relayPassword: string;
}

/**
 * Turns on LOGIN for `pns_app` and `pns_relay` and sets their passwords (spec 0003).
 * Run as the migrator after `db:migrate`, which creates both roles. Safe to run
 * again. The passwords are escaped with `escapeLiteral` and never logged.
 */
export async function setupRoles(migratorUrl: string, passwords: RolePasswords): Promise<void> {
  const client = new Client({ connectionString: migratorUrl, application_name: "pns-roles" });
  await client.connect();
  try {
    const { rows } = await client.query<{ rolname: string }>(
      "select rolname from pg_roles where rolname = any($1)",
      [[APP_ROLE, RELAY_ROLE]],
    );
    const missing = [APP_ROLE, RELAY_ROLE].filter((r) => !rows.some((row) => row.rolname === r));
    if (missing.length > 0) {
      throw new Error(`Roles missing: ${missing.join(", ")}. Run db:migrate first.`);
    }
    // ALTER ROLE takes no bind parameters, hence the escaped literal.
    await client.query(
      `ALTER ROLE ${APP_ROLE} LOGIN PASSWORD ${escapeLiteral(passwords.appPassword)}`,
    );
    await client.query(
      `ALTER ROLE ${RELAY_ROLE} LOGIN PASSWORD ${escapeLiteral(passwords.relayPassword)}`,
    );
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
