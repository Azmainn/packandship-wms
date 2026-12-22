import "reflect-metadata";
import {
  Controller,
  Get,
  InternalServerErrorException,
  NotFoundException,
  type INestApplication,
} from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import * as Sentry from "@sentry/nestjs";
import type { ErrorEvent } from "@sentry/nestjs";
import { ApiErrorFilter } from "../common/error.filter";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initSentry, reportToSentry, scrubEvent } from "./sentry";

// Spec 0007, AC-9.
describe("scrubEvent", () => {
  it("keeps method and path only; drops user, extra, breadcrumbs, frame vars; masks emails", () => {
    const event = scrubEvent({
      type: undefined,
      message: "failed for buyer@example.com",
      request: {
        method: "POST",
        url: "https://x/api/invites?token=abc",
        headers: { cookie: "sid=1" },
        data: { password: "p" },
        cookies: { sid: "1" },
        query_string: "token=abc",
      },
      user: { email: "buyer@example.com", ip_address: "1.2.3.4" },
      extra: { body: "x" },
      breadcrumbs: [{ message: "m" }],
      exception: {
        values: [
          {
            value: "duplicate key for owner@example.org",
            stacktrace: { frames: [{ function: "f", vars: { password: "p" } }] },
          },
        ],
      },
    });
    expect(event.request).toEqual({ method: "POST", url: "https://x/api/invites" });
    expect(event.user).toBeUndefined();
    expect(event.extra).toBeUndefined();
    expect(event.breadcrumbs).toBeUndefined();
    expect(event.message).toBe("failed for [email]");
    expect(event.exception?.values?.[0]?.value).toBe("duplicate key for [email]");
    expect(event.exception?.values?.[0]?.stacktrace?.frames?.[0]?.vars).toBeUndefined();
  });

  it("cleans tags, and passwords in messages", () => {
    const event = scrubEvent({
      type: undefined,
      message: "can't reach postgresql://pns_app:DB-PW@db:5432/pns",
      tags: { queue: "events.probe", attempt: 3, reason: "no buyer@example.com", token: "T-1" },
    });
    expect(event.message).toBe("can't reach postgresql://[redacted]@db:5432/pns");
    expect(event.tags).toEqual({
      queue: "events.probe",
      attempt: 3,
      reason: "no [email]",
      token: "[redacted]",
    });
  });

  it("does not start without a DSN", () => {
    expect(initSentry({ DEPLOY_ENV: "staging" })).toBe(false);
  });
});

@Controller()
class BoomController {
  @Get("boom")
  boom(): never {
    throw new Error("database exploded for buyer@example.com");
  }
  @Get("boom/provider")
  provider(): never {
    // What an HTTP client throws when the other side refuses us.
    throw Object.assign(new Error("the carrier said no"), { status: 401 });
  }
  @Get("boom/nest")
  nest(): never {
    throw new InternalServerErrorException("details for us only");
  }
  @Get("missing")
  missing(): never {
    throw new NotFoundException();
  }
}

describe("Sentry in the Nest app", () => {
  const sent: ErrorEvent[] = [];
  let app: INestApplication;

  beforeAll(async () => {
    expect(
      initSentry(
        {
          SENTRY_DSN: "https://public@o0.ingest.sentry.io/1",
          DEPLOY_ENV: "staging",
          RENDER_GIT_COMMIT: "abcdef0123",
        },
        {
          // Record envelopes instead of sending them anywhere.
          transport: (options) =>
            Sentry.createTransport(options, () => Promise.resolve({ statusCode: 200 })),
        },
      ),
    ).toBe(true);
    // Capture what would be sent, after beforeSend ran, instead of sending it.
    Sentry.getClient()?.on("beforeSendEvent", (event) => {
      sent.push(event as ErrorEvent);
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [BoomController],
      providers: [{ provide: APP_FILTER, useClass: ApiErrorFilter }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    await Sentry.close(0);
  });

  it("reports an unexpected error with env and release, scrubbed; the answer says nothing about it", async () => {
    const res = await request(app.getHttpServer() as Server)
      .get("/boom")
      .set("cookie", "sid=SECRET");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ code: "INTERNAL_ERROR", message: "Something went wrong" });
    await Sentry.flush(1000);
    const event = sent.find((e) => e.exception);
    expect(event?.environment).toBe("staging");
    expect(event?.release).toBe("abcdef0");
    expect(JSON.stringify(event)).not.toContain("buyer@example.com");
    expect(JSON.stringify(event)).not.toContain("SECRET");
  });

  it("an outside service's own 4xx, or a planned looking 5xx, is our problem: a reported 500", async () => {
    for (const path of ["/boom/provider", "/boom/nest"]) {
      const before = sent.filter((e) => e.exception).length;
      const res = await request(app.getHttpServer() as Server).get(path);
      expect([res.status, res.body]).toEqual([
        500,
        { code: "INTERNAL_ERROR", message: "Something went wrong" },
      ]);
      await Sentry.flush(1000);
      expect(sent.filter((e) => e.exception).length).toBe(before + 1);
    }
  });

  it("does not report a 4xx", async () => {
    const before = sent.length;
    await request(app.getHttpServer() as Server)
      .get("/missing")
      .expect(404);
    await Sentry.flush(1000);
    expect(sent.length).toBe(before);
  });

  it("reports a dead letter with scalar tags only", async () => {
    reportToSentry("job dead lettered", { queue: "events.probe", jobId: "j1", eventId: null });
    await Sentry.flush(1000);
    const event = sent.find((e) => e.message === "job dead lettered");
    expect(event?.tags).toMatchObject({ queue: "events.probe", jobId: "j1" });
    expect(event?.tags).not.toHaveProperty("eventId");
  });
});
