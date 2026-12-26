import { jobs } from "@pns/shared";

/** pg-boss lives in this schema; migration 0001 grants the app and relay roles on it. */
export const PGBOSS_SCHEMA = "pgboss";

/**
 * Queue settings live next to the handlers. `pnpm db:migrate` creates every queue
 * listed here as the migrator; the app only checks they exist (spec 0003).
 */
export const DEAD_LETTER_QUEUE = "system.dead-letter";

/** What every queue shares; completed jobs are kept 7 days (spec 0001). */
const options = {
  retryLimit: 3,
  retryDelay: 5,
  retryBackoff: true,
  deadLetter: DEAD_LETTER_QUEUE,
  deleteAfterSeconds: 7 * 24 * 3600,
} as const;

export const queueDefinitions = [
  { name: jobs.noop.name, options },
  { name: jobs.eventProbe.name, options },
  {
    name: jobs.ordersRecheckClient.name,
    // Orders wait for this job and it is safe to repeat, so it outlasts a short outage: the
    // pause doubles from 5 seconds to at most 15 minutes, together at least 80 minutes.
    options: { ...options, retryLimit: 12, retryDelayMax: 15 * 60 },
  },
  { name: jobs.authCleanup.name, options: { ...options, retryLimit: 2, retryDelay: 60 } },
  { name: jobs.stockCheckLedger.name, options: { ...options, retryLimit: 2, retryDelay: 60 } },
] as const;

/**
 * Cron schedules, in UTC, created by `pnpm db:migrate`: the auth cleanup (spec 0004) and the
 * stock ledger check (spec 0017), both once a day.
 */
export const scheduleDefinitions = [
  { name: jobs.authCleanup.name, cron: "17 8 * * *" },
  { name: jobs.stockCheckLedger.name, cron: "37 8 * * *" },
] as const;
