import "reflect-metadata";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Database } from "@pns/db";
import { createTestDatabase, testBaseUrl, type TestDatabase } from "@pns/db/testing";
import { setupQueues } from "@pns/worker";

// Integration: boots the real API as the app login (pns_app) on its own migrated
// database. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();

describe.skipIf(!baseUrl && !process.env.CI)("GET /api/health", () => {
  let app: NestExpressApplication;
  let tdb: TestDatabase;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    process.env.DATABASE_URL = tdb.appUrl;
    process.env.DATABASE_RELAY_URL = tdb.relayUrl;
    process.env.DATABASE_AUTH_URL = tdb.authUrl;
    // Imported here, not at the top: loading AppModule validates env, which must not
    // run when the suite is skipped (no DATABASE_URL).
    const { AppModule } = await import("../app.module.js");
    const { configureApp } = await import("../bootstrap.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
    configureApp(app);
    await app.init();
  }, 30_000);
  afterAll(async () => {
    await app?.close();
    await tdb?.drop();
  });

  it("reports database and queue up, and which build answered (spec 0007, AC-10)", async () => {
    const res = await request(app.getHttpServer()).get("/api/health").expect(200);
    expect(res.body).toMatchObject({
      status: "ok",
      info: { database: { status: "up" }, auth: { status: "up" }, queue: { status: "up" } },
      release: { deployEnv: "development", commit: null },
    });
  });

  it("serves nothing outside the /api prefix", async () => {
    await request(app.getHttpServer()).get("/health").expect(404);
  });

  it("refuses to start on a login that could skip row level security", async () => {
    const { assertRestrictedLogin } = await import("../infra.module.js");
    // The migrator owns the tables, so it must be refused.
    const owner = new Database({ connectionString: tdb.url, poolMax: 1, applicationName: "t" });
    await expect(assertRestrictedLogin(owner)).rejects.toThrow(/must use the app login/);
    const ok = new Database({ connectionString: tdb.appUrl, poolMax: 1, applicationName: "t" });
    await expect(assertRestrictedLogin(ok)).resolves.toBeUndefined();
    await ok.close();
    // The relay login passes the RLS checks but is not the app's login (spec 0007).
    const relay = new Database({
      connectionString: tdb.relayUrl,
      poolMax: 1,
      applicationName: "t",
    });
    await expect(assertRestrictedLogin(relay)).rejects.toThrow(/is not pns_app/);
  });

  it("refuses to start when the auth pool is missing, not pns_auth, or the owner (spec 0009 AC-17)", async () => {
    const { assertAuthLogin } = await import("../infra.module.js");
    const withAuth = (authConnectionString?: string) =>
      new Database({
        connectionString: tdb.appUrl,
        poolMax: 1,
        applicationName: "t",
        ...(authConnectionString ? { authConnectionString } : {}),
      });
    await expect(assertAuthLogin(withAuth())).rejects.toThrow(/"none" is not configured/);
    // The app login is not Better Auth's, even though it passes the RLS checks.
    await expect(assertAuthLogin(withAuth(tdb.appUrl))).rejects.toThrow(
      /DATABASE_AUTH_URL must use the auth login \(pns_auth\); "pns_app" is not pns_auth/,
    );
    // The migrator: a superuser locally and in CI, a table owner on Render.
    await expect(assertAuthLogin(withAuth(tdb.url))).rejects.toThrow(
      /must use the auth login.*(superuser|owns)/,
    );
    const ok = withAuth(tdb.authUrl);
    await expect(assertAuthLogin(ok)).resolves.toBeUndefined();
    await ok.close();
  });
});
