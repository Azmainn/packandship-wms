import { Writable } from "node:stream";
import { BadRequestException, Controller, Get, type INestApplication } from "@nestjs/common";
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

/** What `pg` throws when Postgres refuses a row, with every place a value sits in. */
const postgresError = (value: string) =>
  Object.assign(new Error(`invalid input syntax for type uuid: "${value}"`), {
    severity: "ERROR",
    code: "22P02",
    detail: `Failing row contains (1, ${value}).`,
    where: `unnamed portal parameter $1 = '${value}'`,
    constraint: "stock_movements_qty_check",
  });

/** The same behind drizzle's own error. */
const queryError = (value: string) =>
  new DrizzleQueryError("insert into t (a, b) values ($1, $2)", [value, 7], postgresError(value));

/** An error that refuses to be changed. Nothing drizzle or `pg` throws does today. */
const frozenError = (value: string) => {
  const error = queryError(value);
  Object.freeze(error.cause);
  return Object.freeze(error);
};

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

/** The app's logger and all it wrote. Its destination writes one line at a time, not at once. */
function log() {
  const { stream, text } = capture();
  const destination = scrubbedDestination(stream);
  const written = async () => {
    await new Promise<void>((resolve) => destination.end(resolve));
    return text();
  };
  return { logger: pino(options, destination), written };
}

describe.each(Object.entries(VALUES))("a query error whose value is %s", (_name, value) => {
  it("reaches the log with its SQL, its code and its stack, and no value, in every shape", async () => {
    const { logger, written } = log();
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
    const text = await written();
    expect(text.trim().split("\n")).toHaveLength(9);
    expect(text).not.toContain("HIDE");
    const first = JSON.parse(text.split("\n")[0]!) as { err: { message: string; stack: string } };
    expect(first.err.message).toContain("insert into t (a, b) values ($1, $2)");
    expect(first.err.stack).toContain("query-error.test.ts");
  });

  it("reaches the log without it when no drizzle error stands before it", async () => {
    const { logger, written } = log();
    logger.error(postgresError(value));
    logger.error({ err: postgresError(value) });
    logger.child({ req: { id: 1 } }).error({ err: postgresError(value) });
    logger.error({ err: new Error("outer", { cause: postgresError(value) }) });
    logger.error({ event: "x", error: postgresError(value) });
    logger.error({ deep: { list: [postgresError(value)] } });
    const text = await written();
    expect(text).not.toContain("HIDE");
    const lines = text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { msg?: string; err?: Record<string, string> });
    expect(lines[0]!.msg).toBe("data exception 22P02");
    expect(lines[0]!.err).toMatchObject({ code: "22P02", message: "data exception 22P02" });
    expect(lines[0]!.err!.stack).toContain("query-error.test.ts");
    expect(lines[3]!.err).toMatchObject({ code: "22P02", message: "outer" });
  });

  it("does not reach the log when the error refuses to be cleaned, and the line does", async () => {
    const { logger, written } = log();
    logger.error(frozenError(value));
    logger.error({ err: frozenError(value), context: "ExceptionsHandler" });
    logger.error({ err: new Error("outer", { cause: frozenError(value) }) });
    const text = await written();
    expect(text.trim().split("\n")).toHaveLength(3);
    expect(text).toContain("could not be removed: Error 22P02");
    expect(text).toContain("ExceptionsHandler");
    expect(text).not.toContain("HIDE");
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

it("names the SQLSTATE in the log line, also where Postgres' message stays", async () => {
  const { logger, written } = log();
  const cause = Object.assign(new Error('duplicate key violates "skus_code_key"'), {
    severity: "ERROR",
    code: "23505",
  });
  logger.error({ err: new DrizzleQueryError("select 1", [], cause) });
  logger.error({ err: Object.assign(new Error("no connection"), { code: "ECONNREFUSED" }) });
  const [first, second] = (await written())
    .trim()
    .split("\n")
    .map((l) => (JSON.parse(l) as { err: Record<string, string> }).err);
  expect(first!.code).toBe("23505");
  expect(first!.stack).toContain('"skus_code_key"');
  expect(second).not.toHaveProperty("code");
});

it("takes only a code shaped like a SQLSTATE for an error of Postgres", () => {
  const other = { severity: "high", code: "OUT_OF_PAPER", detail: "tray 2" };
  expect(redact(other)).toEqual(other);
  const error = Object.assign(new Error("22 left"), other);
  dropQueryValues(error);
  expect([error.message, error.detail]).toEqual(["22 left", "tray 2"]);
  expect(redact({ severity: "ERROR", code: "23505", detail: "HIDE" })).toMatchObject({
    detail: "[redacted]",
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
    throw QueryController.next;
  }
  @Get("refused")
  refused(): never {
    throw new BadRequestException("no", { cause: frozenError(VALUES["an address"]) });
  }
  static next: Error;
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
    const errors = Object.values(VALUES).flatMap((v) => [
      { error: queryError(v), says: "insert into t" },
      { error: postgresError(v), says: "data exception 22P02" },
      { error: frozenError(v), says: "could not be removed" },
    ]);
    for (const [i, { error, says }] of errors.entries()) {
      sent.length = 0;
      // Another error in between: Sentry drops one that equals the one before it, and with
      // the values gone these do.
      Sentry.captureException(new Error(`between ${i}`));
      QueryController.next = error;
      await request(app.getHttpServer() as Server)
        .get(`/query/${i}`)
        .expect(500, { code: "INTERNAL_ERROR", message: "Something went wrong" });
      await Sentry.flush(1000);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toContain(says);
      expect(sent[1]).not.toContain("HIDE");
    }
  });

  it("does not change what the caller is told when it can't be cleaned", async () => {
    await request(app.getHttpServer() as Server)
      .get("/refused")
      .expect(400, { code: "BAD_REQUEST", message: "The request is not valid" });
  });

  it("holds none when it did not come through a request", async () => {
    const causes = Object.values(VALUES).flatMap((v) => [
      queryError(v),
      postgresError(v),
      frozenError(v),
    ]);
    for (const [i, cause] of causes.entries()) {
      sent.length = 0;
      // As an unhandled rejection arrives: the raw error, straight to Sentry.
      Sentry.captureException(new Error("outer", { cause }));
      Sentry.captureException(new Error(`between ${i}`));
      await Sentry.flush(1000);
      expect(sent).toHaveLength(2);
      expect(sent[0]).toContain('"type":"Error"');
      expect(sent[0]).not.toContain("HIDE");
    }
  });

  it("keeps the frames of an error of Postgres whose text quotes no value", async () => {
    sent.length = 0;
    const cause = Object.assign(new Error('duplicate key violates "skus_code_key"'), {
      severity: "ERROR",
      code: "23505",
      detail: "Key (code)=(HIDE) already exists.",
      where: "HIDE",
    });
    Sentry.captureException(cause);
    Sentry.captureException(new Error("between frames"));
    await Sentry.flush(1000);
    expect(sent[0]).toContain("skus_code_key");
    expect(sent[0]).toContain("query-error.test.ts");
    expect(sent[0]).not.toContain("HIDE");
    expect(cause).not.toHaveProperty("detail");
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
