import { hash, verify } from "@node-rs/argon2";
import { schema as s, type Database } from "@pns/db";
import { PASSWORD_MAX, PASSWORD_MIN } from "@pns/shared";
import type { Mailer } from "@pns/integrations-email";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { twoFactor } from "better-auth/plugins/two-factor";
import { and, eq } from "drizzle-orm";
import { afterHook } from "./hooks/after";
import { beforeHook } from "./hooks/before";
import { loadUser } from "./hooks/users";
import type { BackgroundWork } from "../common/background";
import { takeRateLimit } from "./ip-limit";
import type { Lockout } from "./lockout";
import type { PasswordPolicy } from "./password-policy";
import { CLIENT_SESSION_SECONDS, SESSION_UPDATE_AGE_SECONDS } from "./session-policy";

/** The session cookie (AC-14). Set by name, so Better Auth adds no prefix of its own. */
export const SESSION_COOKIE = "__Host-pns.session_token";
/** Better Auth's "trust this device" cookie, which we never set and never honour. */
export const TRUST_DEVICE_COOKIE = "pns.trust_device";
/** Express sets this from `req.ip` (trusting `TRUST_PROXY` hops) and drops any client value. */
export const CLIENT_IP_HEADER = "x-pns-client-ip";
/** Reset mails one account can receive per hour (spec 0004 review, 21 Dec 2026). */
const RESET_MAILS_PER_HOUR = 3;
/**
 * The only Better Auth routes left open (spec 0004, API surface). Everything else,
 * sign up included, is disabled, and a test fails if an upgrade adds a route that
 * isn't listed here or explicitly disabled.
 */
export const ALLOWED_AUTH_PATHS = [
  "/sign-in/email",
  "/sign-out",
  "/get-session",
  "/request-password-reset",
  "/reset-password",
  "/change-password",
  "/two-factor/enable",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/two-factor/generate-backup-codes",
  "/two-factor/disable",
] as const;

interface AuthSettings {
  secret: string;
  /** Public origin the browser uses (the web app, which proxies /api). */
  baseURL: string;
  webOrigin: string;
  argon2: { memoryCost: number; timeCost: number; parallelism: number };
  /** Per IP limits (Better Auth). Off only in tests that don't exercise them. */
  rateLimit: boolean;
}

export interface AuthDeps {
  db: Database;
  mailer: Mailer;
  passwords: PasswordPolicy;
  lockout: Lockout;
  settings: AuthSettings;
  /** Work after the answer. */
  background: BackgroundWork;
  log: (event: string, meta: Record<string, unknown>) => void;
}

function authOptions(deps: AuthDeps, disabledPaths: string[]): BetterAuthOptions {
  const { db, settings, lockout, mailer, background, log } = deps;
  // algorithm 2 = Argon2id (a const enum in @node-rs/argon2).
  const argon = { algorithm: 2, ...settings.argon2 };

  return {
    appName: "Pack and Ship",
    secret: settings.secret,
    baseURL: settings.baseURL,
    basePath: "/api/auth",
    trustedOrigins: [settings.webOrigin],
    telemetry: { enabled: false },
    database: drizzleAdapter(db.authDb, {
      provider: "pg",
      schema: {
        user: s.authUser,
        session: s.authSession,
        account: s.authAccount,
        verification: s.authVerification,
        twoFactor: s.authTwoFactor,
        rateLimit: s.authRateLimit,
      },
    }),
    disabledPaths,
    // Reset tokens (and every other new identifier) are stored as a hash. Better Auth
    // still finds a plain row written before this setting.
    verification: { storeIdentifier: "hashed" },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN,
      maxPasswordLength: PASSWORD_MAX,
      resetPasswordTokenExpiresIn: 1800,
      revokeSessionsOnPasswordReset: true,
      password: {
        hash: (password) => hash(password, argon),
        verify: ({ hash: stored, password }) => verify(stored, password),
      },
      // Runs after the answer (`backgroundTasks`), so timing doesn't reveal accounts (AC-10).
      sendResetPassword: async ({ user, token }) => {
        try {
          const orgId = (user as { orgId?: string }).orgId;
          if (!orgId) return;
          const row = await loadUser(db, user.id, orgId);
          if (row?.status !== "active") return;
          const [credential] = await db.authDb
            .select({ id: s.authAccount.id })
            .from(s.authAccount)
            .where(
              and(eq(s.authAccount.userId, user.id), eq(s.authAccount.providerId, "credential")),
            );
          if (!credential) return;
          // Per account, on top of Better Auth's per IP limit: at most 3 reset mails an
          // hour, so many IPs can't flood one inbox. Keyed by the lockout HMAC, no plain email.
          const key = `pns-reset-mail:${lockout.keyFor(row.email)}`;
          if (!(await takeRateLimit(db.authDb, key, RESET_MAILS_PER_HOUR, 3_600_000))) {
            log("auth.reset_email_throttled", { userId: user.id });
            return;
          }
          await mailer.send({
            kind: "reset_password",
            to: row.email,
            name: row.name,
            link: `${settings.webOrigin}/reset-password#t=${encodeURIComponent(token)}`,
          });
        } catch {
          log("auth.reset_email_failed", { userId: user.id });
        }
      },
    },
    user: {
      additionalFields: { orgId: { type: "string", required: true, input: false } },
    },
    session: {
      expiresIn: CLIENT_SESSION_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      cookieCache: { enabled: false },
    },
    rateLimit: {
      enabled: settings.rateLimit,
      storage: "database",
      customRules: {
        "/sign-in/email": { window: 900, max: 30 },
        "/two-factor/*": { window: 900, max: 30 },
        "/request-password-reset": { window: 3600, max: 5 },
      },
    },
    advanced: {
      // Without this Better Auth waits for the reset mail's lookups before it answers.
      backgroundTasks: {
        handler: (task) => background.add(task),
      },
      // Better Auth turns this check off by itself when it thinks it runs in a test.
      disableOriginCheck: false,
      database: { generateId: "uuid" },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      // Secure is set per cookie: Better Auth's own secure mode would prefix the name.
      useSecureCookies: false,
      cookiePrefix: "pns",
      defaultCookieAttributes: { secure: true, sameSite: "lax", httpOnly: true, path: "/" },
      cookies: { session_token: { name: SESSION_COOKIE } },
    },
    // No device is ever trusted to skip the code (spec 0004 AC-4): the before hook
    // drops the request for it, and `bootstrap.ts` drops the cookie.
    plugins: [twoFactor({ issuer: "Pack and Ship" })],
    databaseHooks: {
      session: {
        create: {
          // A user who isn't active never gets a session (AC-11). Same answer as a
          // wrong password, so the status isn't revealed.
          before: async (session) => {
            const [u] = await db.authDb
              .select({ orgId: s.authUser.orgId })
              .from(s.authUser)
              .where(eq(s.authUser.id, session.userId));
            const row = u ? await loadUser(db, session.userId, u.orgId) : undefined;
            if (row?.status !== "active") {
              throw new APIError("UNAUTHORIZED", { message: "Invalid email or password" });
            }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(beforeHook(deps)),
      after: createAuthMiddleware(afterHook(deps)),
    },
  };
}

export type Auth = ReturnType<typeof betterAuth>;

/**
 * Builds the Better Auth instance (spec 0004). Every route the library has that is
 * not in `ALLOWED_AUTH_PATHS` is disabled, read from the library itself, so an
 * upgrade that adds a route can't open it silently.
 */
export function createAuth(deps: AuthDeps): Auth {
  const probe = betterAuth(authOptions(deps, []));
  const allowed = new Set<string>(ALLOWED_AUTH_PATHS);
  const disabled = Object.values(probe.api as Record<string, { path?: string }>)
    .map((e) => e.path)
    .filter((p): p is string => typeof p === "string" && !allowed.has(p));
  return betterAuth(authOptions(deps, [...new Set(disabled)]));
}
