import { withoutQueryValues } from "@pns/db";
import type { Job } from "pg-boss";

/**
 * The error as pg-boss may store it. pg-boss writes out every property of an error, its cause
 * and its list of errors, so a value could sit in any of them: each error is cleaned, and any
 * other object an error carries goes.
 */
function storable(thrown: unknown, seen = new Set<Error>()): Error {
  if (!(thrown instanceof Error)) return new Error("The job threw something that is not an error");
  const error = withoutQueryValues(thrown) as Error;
  if (seen.has(error)) return error;
  seen.add(error);
  const fields = error as unknown as Record<string, unknown>;
  try {
    for (const key of Object.getOwnPropertyNames(error)) {
      const value = fields[key];
      if ((typeof value !== "object" && typeof value !== "function") || value === null) continue;
      if (key === "cause" && value instanceof Error) fields[key] = storable(value, seen);
      else if (key === "errors" && Array.isArray(value)) {
        fields[key] = value.map((e) => storable(e, seen));
      } else delete fields[key];
    }
    return error;
  } catch {
    return new Error("The job failed with an error whose values could not be removed");
  }
}

/**
 * Every handler given to `boss.work` runs through this (spec 0021 AC-1). pg-boss keeps what a
 * handler throws in `pgboss.job.output`, and a failed query's error carries the values it was
 * sent: a customer's address, a note. They are taken out first; the SQL, the SQLSTATE and the
 * constraint stay. A result would be stored too, so a handler has none. `clean-handler.test.ts`
 * fails when a `boss.work` call goes without it.
 */
export const cleanHandler =
  <J extends Job<unknown>>(handler: (batch: J[]) => Promise<void>) =>
  async (batch: J[]): Promise<void> => {
    try {
      await handler(batch);
    } catch (error) {
      throw storable(error);
    }
  };
