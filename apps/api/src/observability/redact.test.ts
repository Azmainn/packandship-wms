import { describe, expect, it } from "vitest";
import { redact, redactText } from "./redact";

// Security audit SC-6 and its review: the last line of defence for logs and Sentry.
describe("redactText", () => {
  it.each([
    "Authorization: Bearer HIDE.me",
    "sent with bearer HIDE-1234567",
    "set-cookie: sid=HIDE; Path=/; other=HIDE",
    "password: HIDE",
    'body {"password":"HIDE it","page":2}',
    String.raw`body {\"access_token\":\"HIDE\"}`,
    "token = HIDE",
    'token="HIDE with a space"',
    "x-api-key: HIDE",
    "postgresql://pns_app:p@HIDE@db:5432/pns",
    "postgresql://pns_app:p/HIDE@db:5432/pns",
    "postgresql://pns_app:1234/HIDE@db:5432/pns",
    "https://user:HIDE@localhost/x",
    "https://user:first@HIDE@localhost/x",
  ])("hides the secret in %s", (text) => {
    const out = redactText(text);
    expect(out).toContain("[redacted]");
    expect(out).not.toContain("HIDE");
  });

  it.each([
    "GET http://localhost:4000/api/v1/files/x@y failed",
    "GET /api/v1/orders?page=2 took 30 ms",
    "Failed query: select token_hash from invites where id = $1",
  ])("keeps %s", (text) => {
    expect(redactText(text)).toBe(text);
  });

  it("stays fast on long text without spaces", () => {
    const started = performance.now();
    for (const part of ["a-", "a@", "://a:", "http://a:", 'token="', "token:", "cookie", "x:1/"])
      redactText(part.repeat(100_000));
    redactText(`Failed query: select 1\nparams: ${"0b6f1c2e-".repeat(30_000)}`);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe("redact", () => {
  it("hides sensitive fields and keeps flags", () => {
    const hidden = { otp: "1", jwt: "1", sessionId: "1", first_name: "1", city: "1", zip: "1" };
    const out = redact({ ...hidden, shipping_address: { name: "1" } }) as object;
    expect(new Set(Object.values(out))).toEqual(new Set(["[redacted]"]));
    // An order note's words (spec 0018), as an input, a stored row or an answer.
    const note = { noteId: "n1", type: "internal", body: "x", body_enc: "x", text: "x" };
    expect(redact({ note })).toEqual({
      note: { ...note, body: "[redacted]", body_enc: "[redacted]", text: "[redacted]" },
    });
    const kept = { emailVerified: true, token: null, author: "x", capacity: 3, code: "NOT_FOUND" };
    expect(redact(kept)).toEqual(kept);
  });
});
