import { APP_ROLE, AUTH_ROLE, type Database } from "./database";

// Boot checks shared by the API and the standalone worker.

/**
 * Refuses to start when `DATABASE_URL`'s login could skip row level security: a
 * superuser, a BYPASSRLS role or a table owner (spec 0003). It must be `pns_app`. Closes `db` when it refuses.
 */
export async function assertRestrictedLogin(db: Database): Promise<void> {
  const { login, problems: found } = await db.checkLogin();
  // Exactly pns_app: the relay login would pass the RLS checks but has other grants.
  const problems = login === APP_ROLE ? found : [...found, `is not ${APP_ROLE}`];
  if (problems.length > 0) {
    await db.close();
    throw new Error(
      `DATABASE_URL must use the app login (pns_app); "${login}" ${problems.join(", ")}. ` +
        "Row level security would not apply.",
    );
  }
}

/**
 * Refuses to start when the auth pool (`DATABASE_AUTH_URL`, ADR 0005) is missing,
 * is not `pns_auth`, or could reach more than the auth tables: a superuser, a
 * BYPASSRLS role, a member of either, or a table owner (spec 0009 AC-17). Closes
 * `db` when it refuses.
 */
export async function assertAuthLogin(db: Database): Promise<void> {
  const check = await db.checkAuthLogin();
  const login = check?.login ?? "none";
  const found = check?.problems ?? ["is not configured"];
  const problems = check && login !== AUTH_ROLE ? [...found, `is not ${AUTH_ROLE}`] : found;
  if (problems.length > 0) {
    await db.close();
    throw new Error(
      `DATABASE_AUTH_URL must use the auth login (pns_auth); "${login}" ${problems.join(", ")}.`,
    );
  }
}
