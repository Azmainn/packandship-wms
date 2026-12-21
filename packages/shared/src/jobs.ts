import { z } from "zod";

/**
 * Job names and payload schemas. Every queue a worker listens on is listed here
 * so API, worker and tests agree on names and payloads.
 */
export const jobs = {
  /** Scaffold check queue: proves a job can be sent and handled end to end. */
  noop: {
    name: "system.noop",
    payload: z.object({ note: z.string().max(200) }),
  },
  /**
   * Outbox probe consumer (spec 0006): handles `system.noop` events once each. The
   * payload is the relay's event job (`eventJobSchema` in events.ts).
   */
  eventProbe: {
    name: "system.event-probe",
    payload: z.object({
      eventId: z.uuid(),
      queue: z.string(),
      orgId: z.uuid(),
      clientId: z.uuid().nullable(),
      type: z.string(),
      payload: z.record(z.string(), z.unknown()),
    }),
  },
  /** Daily sweep of expired sessions, verifications, lockouts and rate limit rows (spec 0004). */
  authCleanup: {
    name: "auth.cleanup",
    payload: z.object({}),
  },
} as const;

export type JobName = (typeof jobs)[keyof typeof jobs]["name"];

/**
 * The only way app code talks to the job queue (ADR 0003). pg-boss sits behind
 * it today; BullMQ could return behind the same port.
 */
export interface JobQueue {
  send<J extends (typeof jobs)[keyof typeof jobs]>(
    job: J,
    payload: z.infer<J["payload"]>,
  ): Promise<string | null>;
  // No dedupe option yet. Consumers dedupe through processed_events (spec 0001), and the
  // outbox relay (feature 8) will key jobs by event id, e.g. pg-boss's caller-supplied
  // job `id`, with a test that a second send of the same event creates no second job.
  /** True when the queue backend is reachable and started. */
  isHealthy(): Promise<boolean>;
}
