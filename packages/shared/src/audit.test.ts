import { describe, expect, it } from "vitest";
import { auditActions } from "./audit";
import { events } from "./events";

// Spec 0006 AC-3: audit details and event payloads hold ids, enums, counts and booleans.
// A free text field would let personal data in, so each one must be listed here on purpose.
const FREE_TEXT_ALLOWED = new Set(["authz.denied.route", "system.noop.note"]);

const kinds = (shape: Record<string, { def: { type: string; format?: string } }>, prefix: string) =>
  Object.entries(shape).map(([k, v]) => ({
    key: `${prefix}.${k}`,
    type: v.def.type,
    format: v.def.format,
  }));

describe("audit and event registries", () => {
  it("allow only safe field types", () => {
    const fields = [
      ...Object.entries(auditActions).flatMap(([a, spec]) => kinds(spec.details.shape, a)),
      ...Object.entries(events).flatMap(([t, spec]) => kinds(spec.payload.shape, t)),
    ];
    for (const f of fields) {
      // A UUID is an id, not free text.
      if (f.type === "string" && f.format === "uuid") continue;
      if (f.type === "string") expect(FREE_TEXT_ALLOWED.has(f.key), f.key).toBe(true);
      else expect(["enum", "boolean", "number"], f.key).toContain(f.type);
    }
  });

  it("refuse an id inside a route pattern", () => {
    const route = auditActions["authz.denied"].details.shape.route;
    expect(route.safeParse("POST /api/v1/invites/:id/resend").success).toBe(true);
    expect(route.safeParse("HEAD (unknown)").success).toBe(true);
    expect(route.safeParse("GET /x (unknown)").success).toBe(false);
    expect(
      route.safeParse("POST /api/v1/invites/0b6f2c1e-1111-4222-8333-944455556666/resend").success,
    ).toBe(false);
    expect(route.safeParse("POST /api/v1/invites/abcdef12/resend").success).toBe(false);
  });
});
