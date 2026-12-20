import { baseEnvSchema, databaseEnvSchema } from "@pns/shared";
import type { z } from "zod";

export const workerEnvSchema = baseEnvSchema.extend(databaseEnvSchema.shape);
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
