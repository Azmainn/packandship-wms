import { describe, expect, it } from "vitest";
import { z } from "zod";
import { auditActions } from "./audit";
import { events } from "./events";

// Spec 0006 AC-3: audit details and event payloads hold ids, enums, counts and booleans.
// A free text field would let personal data in, so each one must be listed here on purpose.
const FREE_TEXT_ALLOWED = new Set(["authz.denied.route", "system.noop.note"]);

// A list of ids is refused too, unless it is listed here on purpose: which clients and
// warehouses a person gained or lost (spec 0024 AC-9; Ayaz, 28 Dec 2026).
const ID_LISTS_ALLOWED = new Set(
  ["clientsAdded", "clientsRemoved", "warehousesAdded", "warehousesRemoved"].map(
    (k) => `user.scopes_changed.${k}`,
  ),
);

type FieldDef = {
  type: string;
  format?: string;
  element?: { def: FieldDef };
  innerType?: { def: FieldDef };
};

/** A field that may be left out is as safe as what it holds. */
const inner = (def: FieldDef): FieldDef =>
  def.type === "optional" && def.innerType ? inner(def.innerType.def) : def;

const kinds = (shape: Record<string, { def: FieldDef }>, prefix: string) =>
  Object.entries(shape).map(([k, v]) => {
    const def = inner(v.def);
    return {
      key: `${prefix}.${k}`,
      // A list of enum values is as safe as one; a list of anything else stays an "array".
      type: def.type === "array" && def.element?.def.type === "enum" ? "enum" : def.type,
      format: def.format,
      idList: def.type === "array" && def.element?.def.format === "uuid",
    };
  });

const SAFE_TYPES = ["enum", "boolean", "number"];

describe("audit and event registries", () => {
  it("allow only safe field types", () => {
    const fields = [
      ...Object.entries(auditActions).flatMap(([a, spec]) => kinds(spec.details.shape, a)),
      ...Object.entries(events).flatMap(([t, spec]) => kinds(spec.payload.shape, t)),
    ];
    for (const f of fields) {
      // A UUID is an id, not free text.
      if (f.type === "string" && f.format === "uuid") continue;
      if (f.idList && ID_LISTS_ALLOWED.has(f.key)) continue;
      if (f.type === "string") expect(FREE_TEXT_ALLOWED.has(f.key), f.key).toBe(true);
      else expect(SAFE_TYPES, f.key).toContain(f.type);
    }
  });

  it("allow a list only when it holds enum values", () => {
    const typeOf = (field: z.ZodType) => kinds({ f: field }, "x")[0]!.type;
    expect(SAFE_TYPES).toContain(typeOf(z.array(z.enum(["a", "b"]))));
    for (const free of [
      z.array(z.string()),
      z.array(z.uuid()),
      z.array(z.strictObject({ a: z.enum(["a"]) })),
      z.array(z.array(z.enum(["a"]))),
    ]) {
      expect(SAFE_TYPES).not.toContain(typeOf(free));
    }
  });

  it("see through a field that may be left out", () => {
    const typeOf = (field: z.ZodType) => kinds({ f: field }, "x")[0]!.type;
    expect(SAFE_TYPES).toContain(typeOf(z.boolean().optional()));
    expect(SAFE_TYPES).not.toContain(typeOf(z.string().optional()));
  });

  it("take only the known keys of the client actions (spec 0015 AC-18)", () => {
    const updated = auditActions["client.updated"].details;
    expect(updated.safeParse({}).success).toBe(true);
    expect(updated.safeParse({ shippingOnly: true }).success).toBe(true);
    expect(updated.safeParse({ name: "Acme" }).success).toBe(false);
    const moved = auditActions["client.status_changed"].details;
    expect(moved.safeParse({ from: "active", to: "paused" }).success).toBe(true);
    expect(moved.safeParse({ from: "active", to: "gone" }).success).toBe(false);
    expect(moved.safeParse({ from: "active", to: "paused", reason: "x" }).success).toBe(false);
  });

  it("take only the known keys of the store actions and events (spec 0015 AC-18)", () => {
    const storeId = "11111111-2222-4333-8444-555555555555";
    const created = auditActions["store.created"].details;
    expect(created.safeParse({ channel: "shopify" }).success).toBe(true);
    expect(created.safeParse({ channel: "shopify", shopDomain: "x" }).success).toBe(false);
    expect(auditActions["store.updated"].details.safeParse({ name: "x" }).success).toBe(false);
    for (const [schema, ids] of [
      [auditActions["store.status_changed"].details, {}],
      [events["store.status_changed"].payload, { storeId }],
    ] as const) {
      expect(schema.safeParse({ ...ids, from: "active", to: "paused" }).success).toBe(true);
      expect(schema.safeParse({ ...ids, from: "active", to: "gone" }).success).toBe(false);
      expect(schema.safeParse({ ...ids, from: "active", to: "paused", name: "x" }).success).toBe(
        false,
      );
    }
    const added = events["store.created"].payload;
    expect(added.safeParse({ storeId, channel: "shopify" }).success).toBe(true);
    expect(added.safeParse({ storeId, channel: "shopify", name: "x" }).success).toBe(false);
  });

  it("take only the known keys of the order edits (spec 0019 AC-10)", () => {
    const [lineId, skuId] = [1, 2].map((n) => `${n}1111111-2222-4333-8444-555555555555`);
    const replaced = auditActions["order.address_replaced"].details;
    expect(replaced.safeParse({}).success).toBe(true);
    expect(replaced.safeParse({ city: "Austin" }).success).toBe(false);
    const matched = auditActions["order.line_matched"].details;
    expect(matched.safeParse({ lineId, skuId }).success).toBe(true);
    expect(matched.safeParse({ lineId, skuId: "TEE" }).success).toBe(false);
    expect(matched.safeParse({ lineId, skuId, title: "Tee" }).success).toBe(false);
  });

  it("take only counts of an edited order, and no value (spec 0028 AC-5)", () => {
    const address = auditActions["order.address_changed"].details;
    expect(address.safeParse({}).success).toBe(true);
    expect(address.safeParse({ city: "Austin" }).success).toBe(false);
    const lines = auditActions["order.lines_changed"].details;
    const counts = { added: 1, removed: 0, quantityChanged: 2 };
    expect(lines.safeParse(counts).success).toBe(true);
    expect(lines.safeParse({ ...counts, title: "Tee" }).success).toBe(false);
    expect(lines.safeParse({ ...counts, removed: -1 }).success).toBe(false);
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
