import { baseEnvSchema, databaseEnvSchema, deployEnvSchema } from "@pns/shared";
import type { z } from "zod";

export const workerEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  .extend(deployEnvSchema.shape);
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
