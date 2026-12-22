import {
  baseEnvSchema,
  databaseEnvSchema,
  deployEnvIssues,
  deployEnvSchema,
  envFlag,
  parseEnv,
} from "@pns/shared";
import { z } from "zod";

const apiEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  .extend(deployEnvSchema.shape)
  .extend({
    /** Better Auth's login, `pns_auth` (ADR 0005). Required: sign in can't work without it. */
    DATABASE_AUTH_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    /** Address to listen on. Unset: every address. Free staging sets 127.0.0.1 (AC-19). */
    LISTEN_HOST: z.union([z.ipv4(), z.ipv6()]).optional(),
    /** Express `trust proxy` hop count; 1 behind one reverse proxy, the web app's included. */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    /** The one allowed browser origin (the CSRF guard and Better Auth check it). */
    WEB_ORIGIN: z.url(),
    /**
     * Run the queue handlers inside the API process. On by default (ADR 0003: one API
     * service until the first real order). Set false once apps/worker runs as its own
     * Render service; the API then only sends jobs.
     */
    WORKER_IN_PROCESS: envFlag.default(true),

    // Authentication (spec 0004).
    /** Signs session cookies, keys the lockout HMAC and encrypts two factor secrets. */
    BETTER_AUTH_SECRET: z.string().min(32),
    /** Public origin of the auth routes; the web origin behind the same origin proxy. */
    BETTER_AUTH_URL: z.url().optional(),
    ARGON2_MEMORY_KIB: z.coerce.number().int().min(19_456).default(19_456),
    ARGON2_ITERATIONS: z.coerce.number().int().min(2).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(8).default(1),
    /** Better Auth's own rate limits. On everywhere except tests, which turn it on per file. */
    AUTH_RATE_LIMIT: envFlag.optional(),
    /**
     * Requests per 15 minutes per address on the public invite and reset endpoints
     * (default 10). Only the browser test stack raises it, because one run signs up
     * more people from one address than a real person would; refused on staging and
     * production.
     */
    PUBLIC_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).optional(),

    // Email (spec 0004). `log` until the `mail.` domain is bought and verified in Resend.
    MAIL_TRANSPORT: z.enum(["resend", "log", "memory"]).default("log"),
    /** Sender on the `mail.` subdomain, e.g. `Pack and Ship <no-reply@mail.example.com>`. */
    EMAIL_FROM: z.string().min(3).optional(),
    RESEND_API_KEY: z.string().min(1).optional(),
    /** Set true on production once the first client is live: `log` mail is then refused. */
    REAL_CUSTOMER_DATA: envFlag.default(false),
  })
  .superRefine((env, ctx) => {
    for (const issue of deployEnvIssues(env)) {
      ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
    }
    // Staging holds fake data only (spec 0001, Stage 0); production never logs mail.
    if (env.DEPLOY_ENV === "staging" && env.REAL_CUSTOMER_DATA) {
      ctx.addIssue({ code: "custom", path: ["REAL_CUSTOMER_DATA"], message: "not on staging" });
    }
    if (
      env.PUBLIC_RATE_LIMIT_MAX !== undefined &&
      (env.DEPLOY_ENV === "staging" || env.DEPLOY_ENV === "production")
    ) {
      ctx.addIssue({ code: "custom", path: ["PUBLIC_RATE_LIMIT_MAX"], message: "tests only" });
    }
    if (env.DEPLOY_ENV === "production" && env.MAIL_TRANSPORT !== "resend") {
      ctx.addIssue({ code: "custom", path: ["MAIL_TRANSPORT"], message: "must be resend" });
    }
    if (env.NODE_ENV === "production" && env.TRUST_PROXY === 0) {
      // Behind the web app's proxy every request would share one IP bucket.
      ctx.addIssue({
        code: "custom",
        path: ["TRUST_PROXY"],
        message: "must be 1 or more in production",
      });
    }
    if (env.MAIL_TRANSPORT === "log" && env.REAL_CUSTOMER_DATA) {
      ctx.addIssue({ code: "custom", path: ["MAIL_TRANSPORT"], message: "log with real data" });
    }
    if (env.MAIL_TRANSPORT === "memory" && env.NODE_ENV !== "test") {
      ctx.addIssue({ code: "custom", path: ["MAIL_TRANSPORT"], message: "memory outside tests" });
    }
    if (env.MAIL_TRANSPORT === "resend") {
      if (!env.EMAIL_FROM)
        ctx.addIssue({ code: "custom", path: ["EMAIL_FROM"], message: "missing" });
      if (!env.RESEND_API_KEY) {
        ctx.addIssue({ code: "custom", path: ["RESEND_API_KEY"], message: "missing" });
      }
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

/** `ConfigModule` validate hook: fail fast at boot, naming bad variables only. */
export function validateApiEnv(raw: Record<string, unknown>): ApiEnv {
  const strings = Object.fromEntries(
    // process.env holds strings only; anything else is dropped rather than stringified.
    Object.entries(raw).map(([k, v]) => [k, typeof v === "string" ? v : undefined]),
  );
  return parseEnv(apiEnvSchema, strings);
}
