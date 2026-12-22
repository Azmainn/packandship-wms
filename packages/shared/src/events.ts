import { z } from "zod";
import { jobs } from "./jobs";

/**
 * Every outbox event type, its payload and the queues the relay sends it to (spec 0006
 * AC-7, AC-8). Payloads carry ids and enums only, never personal data. Business events
 * arrive with their features.
 */
export const events = {
  /** End to end probe: routed to the noop queue. */
  "system.noop": {
    payload: z.strictObject({ note: z.string().max(200) }),
    routes: [jobs.eventProbe.name],
  },
  /** A client was created (spec 0009 AC-1). No consumer yet: the relay marks it sent. */
  "client.created": {
    payload: z.strictObject({ clientId: z.uuid() }),
    routes: [],
  },
} as const satisfies Record<string, { payload: z.ZodObject; routes: readonly string[] }>;

export type EventType = keyof typeof events;
export type EventPayload<T extends EventType> = z.infer<(typeof events)[T]["payload"]>;

export const isEventType = (value: unknown): value is EventType =>
  typeof value === "string" && Object.hasOwn(events, value);

/** What the relay puts in each job, so a consumer knows the event and its tenant. */
export const eventJobSchema = z.strictObject({
  eventId: z.uuid(),
  /** The queue the relay sent it to, so a dead letter can name it. */
  queue: z.string(),
  orgId: z.uuid(),
  clientId: z.uuid().nullable(),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
});
export type EventJob = z.infer<typeof eventJobSchema>;
