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
} as const;

export type JobName = (typeof jobs)[keyof typeof jobs]["name"];

export interface SendOptions {
  /** Caller-supplied key used to dedupe a job (for the outbox relay: the event id). */
  singletonKey?: string;
}

/**
 * The only way app code talks to the job queue (ADR 0003). pg-boss sits behind
 * it today; BullMQ could return behind the same port.
 */
export interface JobQueue {
  send<J extends (typeof jobs)[keyof typeof jobs]>(
    job: J,
    payload: z.infer<J["payload"]>,
    options?: SendOptions,
  ): Promise<string | null>;
  /** True when the queue backend is reachable and started. */
  isHealthy(): Promise<boolean>;
}
