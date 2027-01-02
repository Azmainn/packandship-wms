import {
  baseEnvSchema,
  databaseEnvSchema,
  dataProtectionEnvSchema,
  deployEnvIssues,
  deployEnvSchema,
} from "@pns/shared";
import { z } from "zod";

export const workerEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  // Reads and renews the stores' tokens (spec 0022).
  .extend(dataProtectionEnvSchema.shape)
  .extend(deployEnvSchema.shape)
  // The web's own address, through which a store's messages come in (spec 0026).
  .extend({ WEB_ORIGIN: z.url() })
  .superRefine((env, ctx) => {
    // Same rule as the API and web (spec 0007, AC-11): deployed means NODE_ENV=production.
    for (const issue of deployEnvIssues(env)) {
      ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
    }
  });
