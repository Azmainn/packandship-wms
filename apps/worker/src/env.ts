import {
  baseEnvSchema,
  databaseEnvSchema,
  dataProtectionEnvSchema,
  deployEnvIssues,
  deployEnvSchema,
} from "@pns/shared";

export const workerEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  // Reads and renews the stores' tokens (spec 0022).
  .extend(dataProtectionEnvSchema.shape)
  .extend(deployEnvSchema.shape)
  .superRefine((env, ctx) => {
    // Same rule as the API and web (spec 0007, AC-11): deployed means NODE_ENV=production.
    for (const issue of deployEnvIssues(env)) {
      ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
    }
  });
