import { describe, expect, it } from "vitest";
import { scrubText } from "./scrub";

// Spec 0007, AC-8 and AC-9: found in verify, a failed query's message carried its
// parameter values (an IP address) into Sentry and the log.
describe("scrubText", () => {
  it("drops Drizzle query params but keeps the SQL and the stack", () => {
    const stack =
      "DrizzleQueryError: Failed query: insert into t (a) values ($1)\n" +
      "params: 203.0.113.9,buyer@example.com\n" +
      "    at query (/app/x.js:1:1)\n    at run (/app/y.js:2:2)";
    const out = scrubText(stack);
    expect(out).toContain("insert into t (a) values ($1)");
    expect(out).toContain("params: [redacted]");
    expect(out).toContain("at run (/app/y.js:2:2)");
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
});
