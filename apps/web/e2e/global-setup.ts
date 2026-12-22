import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "pg";
import { runSeed } from "@pns/db";
import { createTestDatabase } from "@pns/db/testing";
import { setupQueues } from "@pns/worker";
import { SESSION_FILE } from "./session";
import { ADMIN_FILE } from "./users";
import { E2E_API_PORT, E2E_WEB_PORT, STATE_FILE, type StackState } from "./stack";

const root = resolve(__dirname, "../../..");
const FIRST_ADMIN = "owner@example.com";

async function waitFor(url: string, timeoutMs = 60_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} did not come up`);
}

/** Fresh database, first admin link, then the built API and web app on e2e ports. */
export default async function globalSetup(): Promise<void> {
  // A session saved by an earlier run belongs to a database that is gone.
  rmSync(SESSION_FILE, { force: true });
  rmSync(ADMIN_FILE, { force: true });
  const baseUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!baseUrl) throw new Error("Set DATABASE_MIGRATOR_URL (see README) to run the e2e tests.");
  const tdb = await createTestDatabase(baseUrl);
  const children: ChildProcess[] = [];
  try {
    await setupQueues(tdb.url);
    const { orgId } = await runSeed(tdb.url);
    // Two made up clients on the default warehouse: ACME for the client admin story
    // (spec 0005), and a second so the client switcher has a choice (spec 0008).
    const db = new Client({ connectionString: tdb.url });
    await db.connect();
    try {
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
      // One run accepts six invites and a reset from one address (spec 0008 shell test).
      PUBLIC_RATE_LIMIT_MAX: "100",
      DATABASE_URL: tdb.appUrl,
      DATABASE_RELAY_URL: tdb.relayUrl,
      DATABASE_AUTH_URL: tdb.authUrl,
      DATABASE_MIGRATOR_URL: tdb.url,
      WEB_ORIGIN: webOrigin,
      BETTER_AUTH_URL: webOrigin,
      BETTER_AUTH_SECRET: "e2e-only-secret-0123456789abcdef-0123456789",
      MAIL_TRANSPORT: "log",
      REAL_CUSTOMER_DATA: "false",
      LOG_LEVEL: "info",
    };
    const out = execFileSync(
      process.execPath,
      ["dist/scripts/auth-cli.js", "invite-admin", "--email", FIRST_ADMIN, "--name", "Owner"],
      { cwd: join(root, "apps/api"), env: apiEnv, encoding: "utf8" },
    );
    const firstAdminLink = out.match(/https?:\/\/\S+#t=\S+/)?.[0];
    if (!firstAdminLink) throw new Error("auth:invite-admin printed no link");

    const apiLog = join(tmpdir(), `pns-e2e-api-${Date.now()}.log`);
    const logFd = openSync(apiLog, "a");
    const api: ChildProcess = spawn(process.execPath, ["dist/main.js"], {
      cwd: join(root, "apps/api"),
      env: apiEnv,
      stdio: ["ignore", logFd, logFd],
    });
    children.push(api);
    // The same server and files as the web image (apps/web/Dockerfile).
    const standalone = join(root, "apps/web/.next/standalone/apps/web");
    for (const dir of [".next/static", "public"])
      cpSync(join(root, "apps/web", dir), join(standalone, dir), { recursive: true });
    const web: ChildProcess = spawn(process.execPath, ["server.js"], {
      cwd: standalone,
      env: {
        ...process.env,
        NODE_ENV: "production",
        DEPLOY_ENV: "development",
        PORT: String(E2E_WEB_PORT),
        HOSTNAME: "0.0.0.0",
        API_INTERNAL_URL: `http://localhost:${E2E_API_PORT}`,
      },
      stdio: "ignore",
    });
    children.push(web);
    const state: StackState = {
      dbName: new URL(tdb.url).pathname.slice(1),
      baseUrl,
      apiLog,
      firstAdminLink,
      firstAdminEmail: FIRST_ADMIN,
      pids: [api.pid!, web.pid!],
    };
    writeFileSync(STATE_FILE, JSON.stringify(state));
    await waitFor(`http://localhost:${E2E_API_PORT}/api/health`);
    await waitFor(`${webOrigin}/sign-in`);
  } catch (error) {
    // Playwright skips teardown when setup fails, so clean up here.
    for (const child of children) child.kill("SIGTERM");
    await tdb.drop();
    throw error;
  }
}
