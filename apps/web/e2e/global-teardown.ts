import { Client } from "pg";
import { readState } from "./stack";

/** Stops the two servers and drops the throwaway database. */
export default async function globalTeardown(): Promise<void> {
  const state = readState();
  if (process.env.E2E_KEEP === "1") return; // leave the stack up to poke at it
  for (const pid of state.pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
  await new Promise((r) => setTimeout(r, 500));
  const c = new Client({ connectionString: state.baseUrl });
  await c.connect();
  try {
    await c.query(`DROP DATABASE IF EXISTS ${state.dbName} WITH (FORCE)`);
  } finally {
    await c.end();
  }
}
