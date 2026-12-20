import "reflect-metadata";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { configureApp } from "../bootstrap";

// Integration: boots the real API against Postgres. Uses DATABASE_URL when set.
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("GET /api/health", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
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
