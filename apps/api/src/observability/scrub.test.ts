import { describe, expect, it } from "vitest";
import { scrubText } from "./scrub";

// Spec 0007, AC-8 and AC-9: found in verify, a failed query's message carried its
// parameter values (an IP address) into Sentry and the log.
describe("scrubText", () => {
  it("drops Drizzle query params and all that follows, and keeps the SQL", () => {
    const stack =
      "DrizzleQueryError: Failed query: insert into t (a) values ($1)\n" +
      "params: 203.0.113.9,buyer@example.com\n" +
      "    at query (/app/x.js:1:1)\n    at run (/app/y.js:2:2)";
    const out = scrubText(stack);
    expect(out).toContain("insert into t (a) values ($1)");
    expect(out).toContain("params: [redacted]");
    // Text cannot tell a real stack line from a value's: query-error.test.ts keeps the stack.
    expect(out).not.toContain("/app/");
    expect(out).not.toContain("203.0.113.9");
    expect(out).not.toContain("buyer@example.com");
  });

  it("drops params at the end of a message, and multi line values", () => {
    expect(scrubText("Failed query: select 1\nparams: a\nb")).toBe(
      "Failed query: select 1\nparams: [redacted]",
    );
  });

  it("keeps the address on the log mail line only (MAIL_TRANSPORT=log)", () => {
    const line = '[mail:log] kind=invite to=op@example.com subject="x" link=http://l#t=1';
    expect(scrubText(line)).toBe(line);
  });

  it("masks emails anywhere else", () => {
    expect(scrubText("no user owner@example.org here")).toBe("no user [email] here");
  });

  it("stays fast on a long string without an email (security audit S-5)", () => {
    const start = performance.now();
    scrubText("a".repeat(200_000));
    scrubText("a@".repeat(100_000));
    scrubText(`x\nparams: ${"\n".repeat(19_000)}y`);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it("cuts a very long string, and still masks what is left", () => {
    const out = scrubText(`owner@example.org ${"x".repeat(50_000)}`);
    expect(out.startsWith("[email] ")).toBe(true);
    expect(out.length).toBeLessThan(21_000);
  });

  it("leaves no half address at the cut", () => {
    for (let before = 19_975; before < 20_000; before++) {
      const out = scrubText(`${"x ".repeat(10_000).slice(0, before - 1)} owner@example.org tail`);
      expect(out).not.toContain("owner@");
    }
  });
});
