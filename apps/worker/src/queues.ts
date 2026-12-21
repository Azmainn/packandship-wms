import { jobs } from "@pns/shared";

/** pg-boss lives in this schema; migration 0001 grants the app and relay roles on it. */
export const PGBOSS_SCHEMA = "pgboss";

/**
 * Queue settings live next to the handlers. `pnpm db:migrate` creates every queue
 * listed here as the migrator; the app only checks they exist (spec 0003). Feature 8
 * adds the full queue table.
 */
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
  {
    name: jobs.eventProbe.name,
    options: {
      retryLimit: 3,
      retryDelay: 5,
      retryBackoff: true,
      deadLetter: DEAD_LETTER_QUEUE,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  {
    name: jobs.authCleanup.name,
    options: {
      retryLimit: 2,
      retryDelay: 60,
      retryBackoff: true,
      deadLetter: DEAD_LETTER_QUEUE,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
] as const;

/** Cron schedules, in UTC, created by `pnpm db:migrate` (spec 0004: auth cleanup daily). */
export const scheduleDefinitions = [{ name: jobs.authCleanup.name, cron: "17 8 * * *" }] as const;
