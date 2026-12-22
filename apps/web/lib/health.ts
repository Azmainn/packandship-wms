import { z } from "zod";
import { api, ApiFailure } from "./api";

/** Shape of `GET /api/health` (NestJS terminus). Validated before the page uses it. */
export const healthSchema = z.object({
  status: z.enum(["ok", "error", "shutting_down"]),
  details: z.record(z.string(), z.object({ status: z.enum(["up", "down"]) })).default({}),
});

/** Reads the health. The API's `503` still says which part is down, so it is an answer too. */
export const loadHealth = () =>
  api("/api/health", { schema: healthSchema }).catch((error: unknown) => {
    if (error instanceof ApiFailure && error.details)
      return healthSchema.parse({ status: "error", details: error.details });
    throw error;
  });
