import { z } from "zod";

/**
 * Thrown when environment variables fail validation. The message names the
 * variables and the rule they broke; it never includes a value (CLAUDE.md rule 12).
 */
export class EnvError extends Error {
  constructor(public readonly problems: ReadonlyArray<{ name: string; problem: string }>) {
    super("Invalid environment:\n" + problems.map((p) => `  - ${p.name}: ${p.problem}`).join("\n"));
    this.name = "EnvError";
  }
}

/** Parse `source` (usually `process.env`) with a Zod object schema, or throw an `EnvError`. */
export function parseEnv<S extends z.ZodObject>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
): z.infer<S> {
  // An empty value counts as unset: Render keeps a blank `sync: false` variable as "",
  // and Docker turns an unset build argument promoted to ENV into "" (spec 0007).
  const present = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ""));
  const result = schema.safeParse(present);
  const problems = "DEPLOY_ENV" in schema.shape ? deployEnvGiven(present) : [];
  if (result.success && problems.length === 0) return result.data;
  for (const issue of result.error?.issues ?? []) {
    const name = issue.path.map(String).join(".") || "(root)";
    const missing = issue.code === "invalid_type" && present[name] === undefined;
    problems.push({ name, problem: missing ? missingText(name) : describe(issue) });
  }
  throw new EnvError(problems);
}

/** How to make one that is missing. A new one is only right before the first order is stored. */
const HOW_TO_MAKE: Record<string, string> = {
  DATA_ENCRYPTION_KEYS: "k1: followed by the output of `openssl rand -base64 32`",
  DATA_INDEX_KEY: "the output of `openssl rand -base64 32`",
};
const missingText = (name: string): string =>
  Object.hasOwn(HOW_TO_MAKE, name)
    ? `missing (for a first setup: ${HOW_TO_MAKE[name]})`
    : "missing";

/**
 * Every production rule hangs on `DEPLOY_ENV`, so a production build must be told which
 * one it is, and nothing on Render (which sets `RENDER`) may call itself development.
 * Checked on the raw values: a schema's default would hide a missing one.
 */
function deployEnvGiven(
  env: Record<string, string | undefined>,
): Array<{ name: string; problem: string }> {
  if (env.NODE_ENV === "production" && env.DEPLOY_ENV === undefined) {
    return [{ name: "DEPLOY_ENV", problem: "missing (required when NODE_ENV is production)" }];
  }
  if (env.RENDER !== undefined && (env.DEPLOY_ENV ?? "development") === "development") {
    return [{ name: "DEPLOY_ENV", problem: "must be staging or production on Render" }];
  }
  return [];
}

function describe(issue: z.core.$ZodIssue): string {
  // Zod messages can echo the received value for some issue kinds; keep only the rule.
  switch (issue.code) {
    case "invalid_type":
      return `expected ${issue.expected}`;
    case "invalid_value":
      return `must be one of ${issue.values.map(String).join(", ")}`;
    case "too_small":
      return `must be at least ${String(issue.minimum)}`;
    case "too_big":
      return `must be at most ${String(issue.maximum)}`;
    case "invalid_format":
      return `must be a valid ${issue.format}`;
    case "custom":
      // Our own refinements: fixed wording that never includes the value.
      return issue.message || "invalid value";
    default:
      return "invalid value";
  }
}

/**
 * A database login's password. Plain ASCII only: Postgres normalises other characters
 * before hashing, and we hash it ourselves (`setupRoles`).
 */
export const rolePasswordSchema = z
  .string()
  .min(16)
  .refine((v) => /^[\x20-\x7e]*$/.test(v), "must hold plain ASCII characters only");

/** Common env fields. Apps extend this with only the variables they use. */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

/** Where a process runs (spec 0007). Not `NODE_ENV`: staging and production both build for production. */
export const DEPLOY_ENVS = ["development", "staging", "production"] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

/**
 * Deploy facts every app reads (spec 0007). `RENDER_GIT_COMMIT` is set by Render on
 * each deploy; `SENTRY_DSN` is optional, and without it errors are only logged.
 */
export const deployEnvSchema = z.object({
  DEPLOY_ENV: z.enum(DEPLOY_ENVS).default("development"),
  RENDER_GIT_COMMIT: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .optional(),
  SENTRY_DSN: z.url({ protocol: /^https?$/ }).optional(),
});

/** The release a process reports in health answers, logs and Sentry: env and short commit. */
export function releaseOf(env: { DEPLOY_ENV: DeployEnv; RENDER_GIT_COMMIT?: string | undefined }): {
  deployEnv: DeployEnv;
  commit: string | null;
} {
  return { deployEnv: env.DEPLOY_ENV, commit: env.RENDER_GIT_COMMIT?.slice(0, 7) ?? null };
}

/** A deployed env (staging, production) must build and run as `NODE_ENV=production`. */
export function deployEnvIssues(env: {
  NODE_ENV: string;
  DEPLOY_ENV: DeployEnv;
}): Array<{ path: string; message: string }> {
  return env.DEPLOY_ENV !== "development" && env.NODE_ENV !== "production"
    ? [{ path: "NODE_ENV", message: "must be production when DEPLOY_ENV is staging or production" }]
    : [];
}

/** `"true"`/`"false"` (and 1/0) env flag. */
export const envFlag = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

/** A Postgres connection string. */
export const pgUrlSchema = z.url({ protocol: /^postgres(ql)?$/ });

export const databaseEnvSchema = z.object({
  DATABASE_URL: pgUrlSchema,
  /** The outbox relay's login, `pns_relay` (spec 0006). Needed where the worker consumes. */
  DATABASE_RELAY_URL: pgUrlSchema.optional(),
  /**
   * Better Auth's login, `pns_auth` (ADR 0005). Required by the API (its schema
   * makes it so) and where the worker consumes (the daily auth sweep).
   */
  DATABASE_AUTH_URL: pgUrlSchema.optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
});

/**
 * Data protection keys (spec 0002). `DATA_ENCRYPTION_KEYS` is a keyring
 * `kid:base64key,kid:base64key` of 32 byte AES-256-GCM keys, active key first.
 * `DATA_INDEX_KEY` is one 32 byte base64 HMAC key for blind indexes. The API and the
 * steps before its start require both and check their shape (`checkDataKeys`, spec 0016).
 */
export const dataProtectionEnvSchema = z.object({
  DATA_ENCRYPTION_KEYS: z.string().min(1),
  DATA_INDEX_KEY: z.string().min(1),
});
