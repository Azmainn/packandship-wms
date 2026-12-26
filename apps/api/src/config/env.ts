import { createDataProtection, DataKeyError } from "@pns/db";
import {
  baseEnvSchema,
  databaseEnvSchema,
  dataProtectionEnvSchema,
  deployEnvIssues,
  deployEnvSchema,
  envFlag,
  parseEnv,
  pgUrlSchema,
} from "@pns/shared";
import { z } from "zod";

const LOCAL_HOSTS = ["localhost", "127.0.0.1"];
const httpUrl = z.url({ protocol: /^https?$/ });

/**
 * Builds the real key set once, so a wrong key stops the start and not a later save (spec
 * 0016 AC-1, AC-2). The issue names the variable and the rule, never a part of a key.
 */
export function checkDataKeys(
  env: z.output<typeof dataProtectionEnvSchema>,
  ctx: z.RefinementCtx,
): void {
  try {
    createDataProtection({
      encryptionKeys: env.DATA_ENCRYPTION_KEYS,
      indexKey: env.DATA_INDEX_KEY,
    });
  } catch (error) {
    if (!(error instanceof DataKeyError)) throw error;
    ctx.addIssue({ code: "custom", path: [error.variable], message: error.rule });
  }
}

const apiEnvSchema = baseEnvSchema
  .extend(databaseEnvSchema.shape)
  .extend(dataProtectionEnvSchema.shape)
  .extend(deployEnvSchema.shape)
  .extend({
    /** Better Auth's login, `pns_auth` (ADR 0005). Required: sign in can't work without it. */
    DATABASE_AUTH_URL: pgUrlSchema,
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    /** Address to listen on. Unset: every address. Free staging sets 127.0.0.1 (AC-19). */
    LISTEN_HOST: z.union([z.ipv4(), z.ipv6()]).optional(),
    /**
     * Express `trust proxy` hop count: 1 takes the last address in `X-Forwarded-For`. On
     * Render that is one of Render's own, so it is only the fallback there (spec 0012).
     */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    /**
     * Where the visitor's address for the rate limits comes from: Cloudflare's header, or
     * `X-Forwarded-For` by `TRUST_PROXY`. Unset: `cloudflare` when deployed, else
     * `forwarded` (spec 0012).
     */
    CLIENT_IP_SOURCE: z.enum(["forwarded", "cloudflare"]).optional(),
    /** The one allowed browser origin (the CSRF guard and Better Auth check it). */
    WEB_ORIGIN: httpUrl,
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
    BETTER_AUTH_URL: httpUrl.optional(),
    ARGON2_MEMORY_KIB: z.coerce.number().int().min(19_456).default(19_456),
    ARGON2_ITERATIONS: z.coerce.number().int().min(2).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(8).default(1),
    /**
     * Better Auth's own rate limits. On everywhere except tests, which turn it on per
     * file; can't be turned off on staging and production.
     */
    AUTH_RATE_LIMIT: envFlag.optional(),
    /** Any true value makes Better Auth skip its origin checks, so never when deployed. */
    TEST: z.string().optional(),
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
    checkDataKeys(env, ctx);
    for (const issue of deployEnvIssues(env)) {
      ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
    }
    // Staging holds fake data only (spec 0001, Stage 0); production never logs mail.
    if (env.DEPLOY_ENV === "staging" && env.REAL_CUSTOMER_DATA) {
      ctx.addIssue({ code: "custom", path: ["REAL_CUSTOMER_DATA"], message: "not on staging" });
    }
    if (env.DEPLOY_ENV !== "development") {
      const refuse = (name: string, message: string) =>
        ctx.addIssue({ code: "custom", path: [name], message });
      if (env.PUBLIC_RATE_LIMIT_MAX !== undefined) refuse("PUBLIC_RATE_LIMIT_MAX", "tests only");
      if (env.AUTH_RATE_LIMIT === false) refuse("AUTH_RATE_LIMIT", "can't be off when deployed");
      if (env.TEST !== undefined) refuse("TEST", "must not be set when deployed");
      // Trusting more hops could let a caller choose the address its rate limits count.
      if (env.TRUST_PROXY > 1) refuse("TRUST_PROXY", "must be 1 when deployed");
      if (env.CLIENT_IP_SOURCE === "forwarded") {
        refuse("CLIENT_IP_SOURCE", "must be cloudflare when deployed");
      }
      for (const name of ["WEB_ORIGIN", "BETTER_AUTH_URL"] as const) {
        const value = env[name];
        if (!value) continue;
        const { protocol, hostname } = new URL(value);
        // CI runs the staging images on its own machine, without a certificate.
        const local = env.DEPLOY_ENV === "staging" && LOCAL_HOSTS.includes(hostname);
        if (protocol !== "https:" && !local) refuse(name, "must be https when deployed");
      }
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

type ParsedEnv = z.infer<typeof apiEnvSchema>;
type ClientIpSource = NonNullable<ParsedEnv["CLIENT_IP_SOURCE"]>;
export type ApiEnv = ParsedEnv & { CLIENT_IP_SOURCE: ClientIpSource };

/** `ConfigModule` validate hook: fail fast at boot, naming bad variables only. */
export function validateApiEnv(raw: Record<string, unknown>): ApiEnv {
  const strings = Object.fromEntries(
    // process.env holds strings only; anything else is dropped rather than stringified.
    Object.entries(raw).map(([k, v]) => [k, typeof v === "string" ? v : undefined]),
  );
  const env = parseEnv(apiEnvSchema, strings);
  const byPlace: ClientIpSource = env.DEPLOY_ENV === "development" ? "forwarded" : "cloudflare";
  return { ...env, CLIENT_IP_SOURCE: env.CLIENT_IP_SOURCE ?? byPlace };
}
