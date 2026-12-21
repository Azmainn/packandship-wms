import { baseEnvSchema, databaseEnvSchema, deployEnvIssues, deployEnvSchema } from "@pns/shared";
import type { z } from "zod";

export const workerEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  .extend(deployEnvSchema.shape)
  .superRefine((env, ctx) => {
    // Same rule as the API and web (spec 0007, AC-11): deployed means NODE_ENV=production.
    for (const issue of deployEnvIssues(env)) {
      ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
    }
  });
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
