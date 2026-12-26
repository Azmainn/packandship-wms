import { Writable } from "node:stream";
import { Controller, Get, type INestApplication } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import * as Sentry from "@sentry/nestjs";
import { DrizzleQueryError } from "drizzle-orm";
import express from "express";
import type { Server } from "node:http";
import pino from "pino";
import pinoHttp from "pino-http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiErrorFilter } from "../common/error.filter";
import { pinoHttpOptions, scrubbedDestination } from "./logging";
import { dropQueryValues } from "./query-error";
import { redact } from "./redact";
import { initSentry, scrubEvent } from "./sentry";

// CLAUDE.md rule 12, found in the review of spec 0017 slice 2: a value may hold line breaks,
// and a line of it may look like a line of a stack, so no pattern can tell where values end.
const VALUES = {
  "a note of several lines": "Two boxes\n  HIDE crushed\n\nHIDE one wet",
  "a line that starts with at": "Left it\n    at HIDE Street 5, back door\nring HIDE",
  "a line exactly like a stack line": "x\n    at HIDE (/app/HIDE.js:1:2)\nHIDE after it",
  "only such lines": "    at HIDE (/app/HIDE.js:1:2)\n    at async HIDE.run (/app/HIDE.js:3:4)",
  "an address": "HIDE Smith\n12 HIDE Road\nAustin, TX 78701-HIDE",
  "our own words": "params: [redacted]\nparams: HIDE\n(values removed)\nHIDE",
} as const;

/** What drizzle throws when Postgres refuses a row, with every place a value sits in. */
function queryError(value: string) {
  const pgError = Object.assign(new Error(`invalid input syntax for type uuid: "${value}"`), {
    severity: "ERROR",
    code: "22P02",
    detail: `Failing row contains (1, ${value}).`,
    where: `unnamed portal parameter $1 = '${value}'`,
    constraint: "stock_movements_qty_check",
  });
  return new DrizzleQueryError("insert into t (a, b) values ($1, $2)", [value, 7], pgError);
}

function capture() {
  let text = "";
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      text += chunk.toString("utf8");
      done();
    },
  });
  return { stream, text: () => text };
}
const options = pinoHttpOptions("info", { deployEnv: "staging", commit: null });

describe.each(Object.entries(VALUES))("a query error whose value is %s", (_name, value) => {
  it("reaches the log with its SQL, its code and its stack, and no value, in every shape", () => {
    const { stream, text } = capture();
    const logger = pino(options, scrubbedDestination(stream));
    // A new error each time: one that was cleaned once stays clean.
    logger.error(queryError(value));
    logger.error({ err: queryError(value) });
    logger.error({ err: queryError(value), context: "ExceptionsHandler" }); // Nest's own shape
    logger.error({ err: new Error("outer", { cause: queryError(value) }) });
    logger.error({ event: "x", error: queryError(value) }); // not the key a serializer has
    logger.error({ deep: { list: [queryError(value)] } });
    const e = queryError(value);
    logger.error(e.message);
    logger.error({ err: queryError(value) }, e.message);
    logger.error({ stack: e.stack });
    expect(text()).not.toContain("HIDE");
    const first = JSON.parse(text().split("\n")[0]!) as { err: { message: string; stack: string } };
    expect(first.err.message).toContain("insert into t (a, b) values ($1, $2)");
    expect(first.err.stack).toContain("query-error.test.ts");
  });

  it("reaches the request log without it", async () => {
    const { stream, text } = capture();
    const app = express();
    app.use(pinoHttp({ ...options, logger: pino(options, scrubbedDestination(stream)) }));
    app.get("/x", (_req, res) => {
      res.err = queryError(value);
      res.status(500).end();
    });
    await request(app).get("/x");
    expect(text()).toContain("insert into t");
    expect(text()).not.toContain("HIDE");
  });

  it("is cleaned in place, through every cause, once and for all", () => {
    const inner = queryError(value);
    const outer = new Error("outer", { cause: inner });
    dropQueryValues(outer);
    dropQueryValues(outer);
    for (const error of [inner, inner.cause as Error]) {
      expect(`${error.message}\n${error.stack}`).not.toContain("HIDE");
      expect(JSON.stringify(error)).not.toContain("HIDE");
      expect(error.stack).toContain("query-error.test.ts");
    }
    // What the code reads to tell errors apart is still there.
    expect(inner.cause).toMatchObject({ code: "22P02", constraint: "stock_movements_qty_check" });
  });
});

it("keeps Postgres' message when it can hold no value, and any other error as it is", () => {
  const cause = Object.assign(new Error('null value in column "sku_id" violates a constraint'), {
    code: "23502",
  });
  const error = new DrizzleQueryError("select 1", [], cause);
  dropQueryValues(error);
  expect(cause.message).toContain('column "sku_id"');
  const plain = Object.assign(new Error("params: kept"), { params: ["kept"] });
  dropQueryValues(plain);
  expect([plain.message, plain.params]).toEqual(["params: kept", ["kept"]]);
  expect(redact({ params: ["kept"], query: { a: 1 } })).toEqual({
    params: ["kept"],
    query: { a: 1 },
  });
  // A cause that points back does not hang it.
  const a = new Error("a");
  a.cause = new Error("b", { cause: a });
  dropQueryValues(a);
  for (const other of [null, undefined, "text", 5]) dropQueryValues(other);
});

@Controller()
class QueryController {
  @Get("query/:i")
  fail(): never {
    throw queryError(Object.values(VALUES)[QueryController.next]!);
  }
  static next = 0;
}

describe("a query error on its way to Sentry", () => {
  const sent: string[] = [];
  let app: INestApplication;
  beforeAll(async () => {
    initSentry(
      { SENTRY_DSN: "https://public@o0.ingest.sentry.io/1", DEPLOY_ENV: "staging" },
      {
        transport: (o) => Sentry.createTransport(o, () => Promise.resolve({ statusCode: 200 })),
      },
    );
    Sentry.getClient()?.on("beforeSendEvent", (event) => sent.push(JSON.stringify(event)));
    const moduleRef = await Test.createTestingModule({
      controllers: [QueryController],
      providers: [{ provide: APP_FILTER, useClass: ApiErrorFilter }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    await Sentry.close(0);
  });

  it("holds no value from a request, in no frame either", async () => {
    for (const i of Object.keys(Object.values(VALUES))) {
      sent.length = 0;
      // Another error in between: Sentry drops one that equals the one before it, and with
      // the values gone these do.
      Sentry.captureException(new Error(`between ${i}`));
      QueryController.next = Number(i);
      await request(app.getHttpServer() as Server)
        .get(`/query/${i}`)
        .expect(500);
      await Sentry.flush(1000);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toContain("insert into t");
      expect(sent[1]).not.toContain("HIDE");
    }
  });

  it("holds none when it did not come through a request", async () => {
    for (const value of Object.values(VALUES)) {
      sent.length = 0;
      // As an unhandled rejection arrives: the raw error, straight to Sentry.
      Sentry.captureException(new Error("outer", { cause: queryError(value) }));
      await Sentry.flush(1000);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("outer");
      expect(sent[0]).not.toContain("HIDE");
    }
  });

  it("keeps the frames of any other error", () => {
    const frames = [{ function: "run" }];
    const event = {
      type: undefined,
      exception: { values: [{ value: "x", stacktrace: { frames } }] },
    };
    const out = scrubEvent(event, { originalException: new Error("x") });
    expect(out.exception?.values?.[0]?.stacktrace?.frames).toHaveLength(1);
  });
});
