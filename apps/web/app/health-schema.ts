import { z } from "zod";

/** Shape of `GET /api/health` (NestJS terminus). Validated before the page uses it. */
export const healthSchema = z.object({
  status: z.enum(["ok", "error", "shutting_down"]),
  details: z.record(z.string(), z.object({ status: z.enum(["up", "down"]) })).default({}),
});

export type Health = z.infer<typeof healthSchema>;
