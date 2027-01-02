import { execFileSync } from "node:child_process";
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { Client } from "pg";
import { runSeed } from "@pns/db";
import { createTestDatabase, testKey } from "@pns/db/testing";
import { jobs } from "@pns/shared";
import { setupQueues } from "@pns/worker";
import { SESSIONS_DIR } from "./session";
import {
  API_DOWN_WEB_PORT,
  E2E_API_PORT,
  E2E_WEB_PORT,
  root,
  startServer,
  startWeb,
  STATE_FILE,
  waitFor,
  WEB_DIR,
  type Server,
  type StackState,
} from "./stack";
import { ADMIN } from "./users";

/** Fails when something listens on `port`: the tests would talk to it, not to this run. */
async function mustBeFree(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error) =>
      reject(
        new Error(
          `The e2e tests need port ${port}, and it can't be used (${error.message}). An earlier run with E2E_KEEP=1 may still be up: its process ids are in ${STATE_FILE}. Stop it, then run again.`,
        ),
      ),
    );
    probe.listen(port, () => probe.close(() => resolve()));
  });
}

/** Fresh database, first admin link, then the built API and web app on e2e ports. */
export default async function globalSetup(): Promise<void> {
  for (const port of [E2E_WEB_PORT, E2E_API_PORT, API_DOWN_WEB_PORT]) await mustBeFree(port);
  // A session saved by an earlier run belongs to a database that is gone.
  rmSync(SESSIONS_DIR, { recursive: true, force: true });
  const baseUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!baseUrl) throw new Error("Set DATABASE_MIGRATOR_URL (see README) to run the e2e tests.");
  const tdb = await createTestDatabase(baseUrl);
  const servers: Server[] = [];
  try {
    await setupQueues(tdb.url);
    const { orgId } = await runSeed(tdb.url);
    // Two made up clients on the default warehouse: ACME for the client admin story
    // (spec 0005), and a second so the client switcher has a choice (spec 0008).
    const db = new Client({ connectionString: tdb.url });
    await db.connect();
    try {
      // The 15 minute look at the stores (spec 0026) would start runs of its own in the middle of
      // a test. The worker's tests cover it.
      await db.query("delete from pgboss.schedule where name = $1", [jobs.channelsPollStores.name]);
      await db.query(
        `insert into clients (org_id, warehouse_id, code, name)
         select $1, id, v.code, v.name from warehouses,
           (values ('ACME', 'Acme Tees'), ('BOLT', 'Bolt Goods')) as v(code, name)
         where org_id = $1 and is_default`,
        [orgId],
      );
    } finally {
      await db.end();
    }

    const webOrigin = `http://localhost:${E2E_WEB_PORT}`;
    const apiEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      DEPLOY_ENV: "development",
      PORT: String(E2E_API_PORT),
      TRUST_PROXY: "1",
      // One run opens and accepts more invites from one address than the real limit allows.
      PUBLIC_RATE_LIMIT_MAX: "100",
      DATABASE_URL: tdb.appUrl,
      DATABASE_RELAY_URL: tdb.relayUrl,
      DATABASE_AUTH_URL: tdb.authUrl,
      DATABASE_MIGRATOR_URL: tdb.url,
      WEB_ORIGIN: webOrigin,
      BETTER_AUTH_URL: webOrigin,
      BETTER_AUTH_SECRET: "e2e-only-secret-0123456789abcdef-0123456789",
      DATA_ENCRYPTION_KEYS: `e2e:${testKey()}`,
      DATA_INDEX_KEY: testKey(),
      MAIL_TRANSPORT: "log",
      REAL_CUSTOMER_DATA: "false",
      LOG_LEVEL: "info",
    };
    const out = execFileSync(
      process.execPath,
      ["dist/scripts/auth-cli.js", "invite-admin", "--email", ADMIN, "--name", "Owner"],
      { cwd: join(root, "apps/api"), env: apiEnv, encoding: "utf8" },
    );
    const firstAdminLink = out.match(/https?:\/\/\S+#t=\S+/)?.[0];
    if (!firstAdminLink) throw new Error("auth:invite-admin printed no link");

    const api = startServer("api", join(root, "apps/api"), "dist/main.js", apiEnv);
    servers.push(api);
    // A build restored from Turbo's cache is unpacked over the last one: pages that build
    // kept while running, and its static files, would be served as if they were new.
    rmSync(join(WEB_DIR, ".next/server/route-cache"), { recursive: true, force: true });
    for (const dir of [".next/static", "public"]) {
      rmSync(join(WEB_DIR, dir), { recursive: true, force: true });
      cpSync(join(root, "apps/web", dir), join(WEB_DIR, dir), { recursive: true });
    }
    const web = startWeb(E2E_WEB_PORT, E2E_API_PORT);
    servers.push(web);
    const state: StackState = {
      dbName: new URL(tdb.url).pathname.slice(1),
      baseUrl,
      apiLog: api.log,
      firstAdminLink,
      pids: [api.child.pid!, web.child.pid!],
    };
    writeFileSync(STATE_FILE, JSON.stringify(state));
    await waitFor(`http://localhost:${E2E_API_PORT}/api/health`, api);
    await waitFor(`${webOrigin}/sign-in`, web);
  } catch (error) {
    // Playwright skips teardown when setup fails, so clean up here.
    for (const { child } of servers) child.kill("SIGTERM");
    await tdb.drop();
    throw error;
  }
}
