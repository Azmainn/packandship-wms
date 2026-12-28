import { z } from "zod";

// The worker runs in the API's process and does its work in its own time (spec 0021), so any of
// its lines may fall into a test that watches the log. A test that says exactly what a request
// logs leaves out these lines, whole and with no other field, and only these. A line that says
// something failed is not among them, so it still fails the test. A test that looks for a
// private value reads every line.

const count = z.int().min(0);
const none = z.literal(0);

const workerLine = z.discriminatedUnion("message", [
  z.strictObject({
    message: z.literal("order stock settled"),
    orderId: z.uuid(),
    outcome: z.enum(["reserved", "short", "released", "kept", "skipped", "repeated"]),
  }),
  z.strictObject({
    message: z.literal("product stock settled"),
    skuId: z.uuid(),
    takenBack: count,
    filled: count,
    skipped: count,
    failed: none,
  }),
  z.strictObject({
    message: z.literal("stock sweep done"),
    kind: z.enum(["pending", "stale", "awaiting"]),
    seen: count,
    reserved: count,
    short: count,
    released: count,
    failed: none,
  }),
  z.strictObject({ message: z.literal("stock ledger checked") }),
  z.strictObject({ message: z.literal("stock reservations checked") }),
  z.strictObject({
    message: z.literal("client orders rechecked"),
    clientId: z.uuid(),
    moved: count,
    failed: none,
  }),
  z.strictObject({
    message: z.literal("auth cleanup done"),
    sessions: count,
    verifications: count,
    lockouts: count,
    rateLimits: count,
  }),
]);

/** Whether a logged entry is one the worker writes unasked, about work that went well. */
export const isWorkerLine = (entry: unknown): boolean => workerLine.safeParse(entry).success;
