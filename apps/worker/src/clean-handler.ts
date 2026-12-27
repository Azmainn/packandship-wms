import { withoutQueryValues } from "@pns/db";
import type { Job } from "pg-boss";

/**
 * Every handler given to `boss.work` runs through this (spec 0021 AC-1). pg-boss keeps what a
 * handler throws in `pgboss.job.output`, and a failed query's error carries the values it was
 * sent: a customer's address, a note. They are taken out first; the SQL, the SQLSTATE and the
 * constraint stay. `clean-handler.test.ts` fails when a `boss.work` call goes without it.
 */
export const cleanHandler =
  <J extends Job<unknown>, Result>(handler: (batch: J[]) => Promise<Result>) =>
  async (batch: J[]): Promise<Result> => {
    try {
      return await handler(batch);
    } catch (error) {
      throw withoutQueryValues(error);
    }
  };
