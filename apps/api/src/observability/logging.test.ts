import { Writable } from "node:stream";
import express from "express";
import pino from "pino";
import pinoHttp from "pino-http";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { pinoHttpOptions, scrubbedDestination } from "./logging";

// Spec 0007, AC-8: JSON lines with request facts, and no secret or customer detail.
function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(...chunk.toString("utf8").split("\n").filter(Boolean));
      done();
    },
  });
  return { lines, stream };
}

describe("request and app logs", () => {
  const secrets = {
    cookie: "better-auth.session_token=SESSION-SECRET-123",
    authorization: "Bearer BEARER-SECRET-456",
    password: "PASSWORD-SECRET-789",
    email: "buyer@example.com",
    token: "QUERY-TOKEN-000",
  };

  it("logs id, method, path, status and time; never headers, bodies, query or secrets", async () => {
    const { lines, stream } = capture();
    const options = pinoHttpOptions("info", { deployEnv: "staging", commit: "abc1234" });
    const logger = pino(options, stream);
    const app = express();
    app.use(pinoHttp({ ...options, logger }));
    app.use(express.json());
    app.post("/api/thing", (req, res) => {
      // App code logging an object it shouldn't: redaction is the second line.
      req.log.info(
        { password: req.body?.password, user: { email: secrets.email, token: "T-1" } },
        "handled",
      );
      res.setHeader("set-cookie", "sid=SET-COOKIE-SECRET");
      res.status(201).json({ ok: true });
    });

    const res = await request(app)
      .post(`/api/thing?token=${secrets.token}`)
      .set("cookie", secrets.cookie)
      .set("authorization", secrets.authorization)
      .send({ password: secrets.password, email: secrets.email })
      .expect(201);

    const all = lines.join("\n");
    for (const value of [...Object.values(secrets), "SET-COOKIE-SECRET", "T-1"]) {
      expect(all).not.toContain(value);
    }
    const done = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.res);
    expect(done).toMatchObject({
      level: 30,
      env: "staging",
      commit: "abc1234",
      req: { method: "POST", path: "/api/thing" },
      res: { status: 201 },
    });
    expect(typeof done?.responseTime).toBe("number");
    expect((done?.req as { id: string }).id).toBe(res.headers["x-request-id"]);
    expect(all).toContain("[redacted]");
  });

  it("keeps a sane incoming request id and replaces a hostile one", async () => {
    const { stream } = capture();
    const options = pinoHttpOptions("info", { deployEnv: "staging", commit: null });
    const app = express();
    app.use(pinoHttp({ ...options, logger: pino(options, stream) }));
    app.get("/x", (_req, res) => res.send("ok"));
    const kept = await request(app).get("/x").set("x-request-id", "req-12345678");
    expect(kept.headers["x-request-id"]).toBe("req-12345678");
    const replaced = await request(app).get("/x").set("x-request-id", "bad id; with spaces");
    expect(replaced.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("5xx logs at error, 4xx at warn", async () => {
    const { lines, stream } = capture();
    const options = pinoHttpOptions("info", { deployEnv: "staging", commit: null });
    const app = express();
    app.use(pinoHttp({ ...options, logger: pino(options, stream) }));
    app.get("/a", (_req, res) => res.status(404).end());
    app.get("/b", (_req, res) => res.status(503).end());
    await request(app).get("/a");
    await request(app).get("/b");
    const levels = lines.map((l) => (JSON.parse(l) as { level: number }).level);
    expect(levels).toEqual([40, 50]);
  });

  it("scrubs query params and emails from messages and errors", async () => {
    const { lines, stream } = capture();
    const logger = pino(
      pinoHttpOptions("info", { deployEnv: "staging", commit: null }),
      scrubbedDestination(stream),
    );
    const err = new Error("Failed query: select 1\nparams: 203.0.113.9,buyer@example.com");
    logger.error({ err }, err.message);
    logger.error({ err, context: "ExceptionsHandler" }); // Nest's own shape
    logger.error(err);
    await vi.waitFor(() => expect(lines).toHaveLength(3)); // written one at a time
    const all = lines.join("\n");
    expect(all).not.toContain("203.0.113.9");
    expect(all).not.toContain("buyer@example.com");
    expect(all).toContain("params: [redacted]");
  });

  it("redacts by field name at any depth and spelling, and passwords inside text", async () => {
    const { lines, stream } = capture();
    const logger = pino(
      pinoHttpOptions("info", { deployEnv: "staging", commit: null }),
      scrubbedDestination(stream),
    );
    logger.info({
      shopify: { access_token: "HIDE-1", refresh_token: "HIDE-2" },
      stripe: { client_secret: "HIDE-3" },
      headers: { Authorization: "Bearer HIDE-4", "x-api-key": "HIDE-5", "Set-Cookie": ["HIDE-6"] },
      job: { payload: { password: "HIDE-7", order: { shipTo: { address1: "HIDE-8" } } } },
      items: [{ token: "HIDE-9" }],
      DATABASE_URL: "postgresql://pns_app:HIDE-10/+=@db:5432/pns",
      CARRIER_CREDENTIALS: { user: "HIDE-11" },
      buyer_email: "HIDE-12",
    });
    logger.info("retry with token=HIDE-13&page=2, or postgresql://pns_app:HIDE-14@db/pns");
    await vi.waitFor(() => expect(lines).toHaveLength(2)); // the second line is queued
    const all = lines.join("\n");
    expect(all.match(/HIDE-\d+/g) ?? []).toEqual([]);
    expect(all).toContain("postgresql://[redacted]@db:5432/pns");
    expect(all).toContain("&page=2");
  });

  it("keeps what logs are for: ids, paths, counts, and the log mail's link", () => {
    const { lines, stream } = capture();
    const logger = pino(
      pinoHttpOptions("info", { deployEnv: "staging", commit: null }),
      scrubbedDestination(stream),
    );
    const mail =
      '[mail:log] kind=reset_password to=op@example.com subject="Reset your password" link=http://localhost:3000/reset-password#t=abc';
    logger.info({ event: "auth.sign_in", userId: "u-1", queue: "events.probe", tries: 2 }, mail);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      event: "auth.sign_in",
      userId: "u-1",
      queue: "events.probe",
      tries: 2,
      msg: mail,
    });
  });
});
