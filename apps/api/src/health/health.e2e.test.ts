import "reflect-metadata";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Integration: boots the real API against Postgres. Uses DATABASE_URL; skipped locally without it, but never skipped in CI.
const url = process.env.DATABASE_URL;

describe.skipIf(!url && !process.env.CI)("GET /api/health", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    // Imported here, not at the top: loading AppModule validates env, which must not
    // run when the suite is skipped (no DATABASE_URL).
    const { AppModule } = await import("../app.module.js");
    const { configureApp } = await import("../bootstrap.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
    configureApp(app);
    await app.init();
  });
  afterAll(() => app?.close());

  it("reports database and queue up", async () => {
    const res = await request(app.getHttpServer()).get("/api/health").expect(200);
    expect(res.body).toMatchObject({
      status: "ok",
      info: { database: { status: "up" }, queue: { status: "up" } },
    });
  });

  it("serves nothing outside the /api prefix", async () => {
    await request(app.getHttpServer()).get("/health").expect(404);
  });
});
