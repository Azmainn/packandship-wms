import { jobs } from "@pns/shared";

/** Queue settings live next to the handlers. Feature 8 adds the full queue table. */
export const DEAD_LETTER_QUEUE = "system.dead-letter";

export const queueDefinitions = [
  {
    name: jobs.noop.name,
    options: {
      retryLimit: 3,
      retryDelay: 5,
      retryBackoff: true,
      deadLetter: DEAD_LETTER_QUEUE,
      // Spec 0001: completed jobs kept 7 days.
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
] as const;
