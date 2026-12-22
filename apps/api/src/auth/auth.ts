import { createHmac } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { recordAudit, schema as s, withBootstrapScope, type Database } from "@pns/db";
import { mfaRequired } from "@pns/domain";
import { PASSWORD_MAX, PASSWORD_MIN, type AuditAction, type AuditDetails } from "@pns/shared";
import type { Mailer } from "@pns/integrations-email";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { twoFactor } from "better-auth/plugins/two-factor";
import { and, eq, isNull } from "drizzle-orm";
import type { BackgroundWork } from "../common/background";
import { takeRateLimit } from "./ip-limit";
import type { Lockout } from "./lockout";
import type { PasswordPolicy } from "./password-policy";
import {
  CLIENT_SESSION_SECONDS,
  SESSION_UPDATE_AGE_SECONDS,
  sessionOverLimit,
} from "./session-policy";

/** The session cookie (AC-14). Set by name, so Better Auth adds no prefix of its own. */
export const SESSION_COOKIE = "__Host-pns.session_token";
/** Better Auth's "trust this device" cookie, which we never set and never honour. */
export const TRUST_DEVICE_COOKIE = "pns.trust_device";
/** Express sets this from `req.ip` (trusting `TRUST_PROXY` hops) and drops any client value. */
export const CLIENT_IP_HEADER = "x-pns-client-ip";
/** Reset mails one account can receive per hour (spec 0004 review, 21 Dec 2026). */
const RESET_MAILS_PER_HOUR = 3;
/** How long a used code is remembered: longer than Better Auth accepts it (one step either side). */
const USED_CODE_MS = 120_000;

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

/** Our users row for an auth user, read in the user's org (spec 0003 bootstrap scope). */
async function loadUser(db: Database, userId: string, orgId: string) {
  return withBootstrapScope(db, orgId, async (tx) => {
    const [row] = await tx
      .select({
        id: s.users.id,
        orgId: s.users.orgId,
        role: s.users.role,
        status: s.users.status,
        name: s.users.name,
        email: s.users.email,
      })
      .from(s.users)
      .where(eq(s.users.id, userId));
    return row;
  });
}

function passwordRejected(reason: string): APIError {
  return new APIError("UNPROCESSABLE_ENTITY", {
    code: "PASSWORD_REJECTED",
    message: "Choose a different password",
    details: { reason },
  });
}

const tooManyAttempts = () =>
  new APIError("TOO_MANY_REQUESTS", {
    code: "TOO_MANY_ATTEMPTS",
    message: "Too many attempts. Try again in 15 minutes.",
  });

const isApiError = (v: unknown): v is APIError => v instanceof APIError;

function authOptions(deps: AuthDeps, disabledPaths: string[]): BetterAuthOptions {
  const { db, settings, lockout, passwords, mailer, background, log } = deps;
  // algorithm 2 = Argon2id (a const enum in @node-rs/argon2).
  const argon = { algorithm: 2, ...settings.argon2 };

  /** The user waiting at the two factor step, from the signed pending cookie. */
  async function pendingTwoFactorUser(ctx: {
    getSignedCookie: (name: string, secret: string) => Promise<string | null | false>;
    context: {
      createAuthCookie: (name: string) => { name: string };
      secret: string;
      internalAdapter: {
        findVerificationValue: (id: string) => Promise<{ value: string } | null>;
        findUserById: (id: string) => Promise<{ id: string; email: string } | null>;
      };
    };
  }): Promise<{ id: string; email: string } | null> {
    const cookie = ctx.context.createAuthCookie("two_factor");
    const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
    if (!identifier) return null;
    const record = await ctx.context.internalAdapter.findVerificationValue(identifier);
    if (!record) return null;
    return ctx.context.internalAdapter.findUserById(record.value);
  }

  /**
   * Takes a two factor code for a user, before it is checked. False when it was
   * already tried in the last two minutes: one database insert decides, so of two
   * requests with the same code only one can win. Only a keyed hash is stored.
   */
  function takeCode(userId: string, code: string): Promise<boolean> {
    const used = createHmac("sha256", settings.secret).update(`code:${userId}:${code}`);
    return takeRateLimit(db.authDb, `pns-code:${used.digest("hex")}`, 1, USED_CODE_MS);
  }

  /**
   * After a completed password reset no older link may set the password again: the
   * user's other reset tokens and half done sign ins go, and an open recovery link
   * is revoked.
   */
  async function endOtherLinks(user: { id: string; orgId: string }): Promise<void> {
    await db.authDb.delete(s.authVerification).where(eq(s.authVerification.value, user.id));
    await db.withScope({ orgId: user.orgId, clientIds: "all", userId: null }, async (tx) => {
      const revoked = await tx
        .update(s.invites)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(s.invites.userId, user.id),
            eq(s.invites.kind, "recovery"),
            isNull(s.invites.acceptedAt),
            isNull(s.invites.revokedAt),
          ),
        )
        .returning({ id: s.invites.id });
      for (const { id } of revoked) {
        await recordAudit(tx, { action: "invite.revoked", orgId: user.orgId, targetId: id });
      }
    });
  }

  /** A signed in caller (change) or a live reset token (reset). */
  async function mayChangePassword(
    ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0],
    body: Record<string, unknown>,
  ): Promise<boolean> {
    if (ctx.path === "/change-password") return Boolean(await getSessionFromCtx(ctx));
    const query = (ctx.query ?? {}) as Record<string, unknown>;
    const token = typeof body.token === "string" ? body.token : query.token;
    if (typeof token !== "string" || !token) return false;
    const row = await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`);
    return Boolean(row && new Date(row.expiresAt).getTime() > Date.now());
  }

  /**
   * Security events into the audit log (spec 0006 AC-4, AC-5): user id and org only,
   * never the email. Better Auth commits its own write first, so this is its own
   * short transaction; a failure is logged and never blocks the sign in.
   */
  async function auditAuth<A extends AuditAction>(
    action: A,
    user: { id: string; orgId: string },
    details: AuditDetails<A>,
    actorIsUser: boolean,
  ): Promise<void> {
    try {
      await db.withScope(
        { orgId: user.orgId, clientIds: "all", userId: actorIsUser ? user.id : null },
        (tx) => recordAudit(tx, { action, orgId: user.orgId, targetId: user.id, details }),
      );
    } catch (e) {
      log("audit.write_failed", { action, error: e instanceof Error ? e.name : "unknown" });
    }
  }

  /** The auth user behind an email (any org), or undefined for an unknown email. */
  async function userByEmail(email: string) {
    const [row] = await db.authDb
      .select({ id: s.authUser.id, orgId: s.authUser.orgId })
      .from(s.authUser)
      .where(eq(s.authUser.email, email.trim().toLowerCase()));
    return row;
  }

  // What the before hook learned about a request, for the after hook (same Request object).
  const pending = new WeakMap<
    object,
    {
      enroll?: { id: string; orgId: string };
      signIn?: boolean;
      resetUserId?: string;
      changer?: { id: string; orgId: string };
    }
  >();
  /**
   * Audit side work (lookups and the write) never changes Better Auth's answer: any
   * failure is logged and swallowed (spec 0006 AC-2 build note).
   */
  const auditSafely = async (work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
    } catch {
      log("audit.write_failed", {});
    }
  };
  const keyOf = (ctx: { request?: Request | undefined }) => ctx.request as object | undefined;

  const TWO_FACTOR_STEP = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code"]);
  // Audited, because someone with a stolen session and password would do these (spec 0006).
  const WEAKENS_TWO_FACTOR = new Map([
    ["/two-factor/disable", "user.two_factor_disabled"],
    ["/two-factor/generate-backup-codes", "user.backup_codes_regenerated"],
  ] as const satisfies [string, AuditAction][]) as ReadonlyMap<
    string,
    "user.two_factor_disabled" | "user.backup_codes_regenerated"
  >;
  // Routes that work without a session (or end one). Every other allowed route acts
  // on an existing session, so it gets the session guard's checks too.
  const NO_SESSION_PATHS = new Set([
    "/sign-in/email",
    "/sign-out",
    "/request-password-reset",
    "/reset-password",
  ]);
  // What a role that needs two factor may do before setting it up (AC-5).
  const BEFORE_MFA_PATHS = new Set([
    "/get-session",
    "/two-factor/enable",
    "/two-factor/verify-totp",
  ]);

  /**
   * The session guard's rules for Better Auth's own signed in routes: an inactive
   * user's sessions all end, a session past its role's limit ends, and a required
   * role without two factor may only set it up.
   */
  async function checkExistingSession(
    ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0],
  ) {
    const found = await getSessionFromCtx(ctx);
    if (!found) return; // signed out, or the two factor sign in step: nothing to check
    const user = found.user as typeof found.user & {
      orgId: string;
      twoFactorEnabled?: boolean | null;
    };
    const row = await loadUser(db, user.id, user.orgId);
    if (!row || row.orgId !== user.orgId || row.status !== "active") {
      await db.authDb.delete(s.authSession).where(eq(s.authSession.userId, user.id));
      throw new APIError("UNAUTHORIZED", {
        code: "UNAUTHENTICATED",
        message: "Sign in to continue",
      });
    }
    if (sessionOverLimit(row.role, new Date(found.session.createdAt))) {
      await db.authDb.delete(s.authSession).where(eq(s.authSession.id, found.session.id));
      throw new APIError("UNAUTHORIZED", {
        code: "SESSION_EXPIRED",
        message: "Your session has ended. Sign in again.",
      });
    }
    if (mfaRequired(row.role) && !user.twoFactorEnabled && !BEFORE_MFA_PATHS.has(ctx.path)) {
      throw new APIError("FORBIDDEN", {
        code: "MFA_ENROLLMENT_REQUIRED",
        message: "Set up two factor sign in first",
      });
    }
  }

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
      before: createAuthMiddleware(async (ctx) => {
        // Browser requests only: the session guard calls getSession itself, server side,
        // and makes the same checks with its own error codes.
        if (ctx.request && !NO_SESSION_PATHS.has(ctx.path)) await checkExistingSession(ctx);
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (ctx.path === "/sign-in/email") {
          if (typeof body.email === "string" && (await lockout.isLocked(body.email))) {
            throw tooManyAttempts();
          }
          return;
        }
        if (TWO_FACTOR_STEP.has(ctx.path)) {
          // Only the sign in step has a pending cookie; enrollment (signed in) has none.
          const waiting = await pendingTwoFactorUser(ctx);
          if (waiting && (await lockout.isLocked(waiting.email))) throw tooManyAttempts();
          const key = keyOf(ctx);
          if (key && waiting) pending.set(key, { signIn: true });
          if (key && !waiting) {
            // Signed in and confirming a new enrollment (two factor not on yet).
            await auditSafely(async () => {
              const session = await getSessionFromCtx(ctx);
              const me = session?.user as
                { id: string; orgId: string; twoFactorEnabled?: boolean | null } | undefined;
              if (me && !me.twoFactorEnabled) {
                pending.set(key, { enroll: { id: me.id, orgId: me.orgId } });
              }
            });
          }
          const userId = waiting?.id ?? (await getSessionFromCtx(ctx))?.user.id;
          const code = typeof body.code === "string" ? body.code : "";
          if (userId && !(await takeCode(userId, code))) {
            // Not a 401: a repeat is no new guess, so the lockout doesn't count it.
            throw new APIError("CONFLICT", {
              code: "CODE_ALREADY_TRIED",
              message: "This code was already tried. Use a new one.",
            });
          }
          return { context: { body: { ...body, trustDevice: false } } };
        }
        if (ctx.path === "/reset-password" || ctx.path === "/change-password") {
          // Only a caller who could change the password gets the breach check, so the
          // route can't be used as a free Pwned Passwords oracle. Better Auth answers
          // the others with its own error.
          if (!(await mayChangePassword(ctx, body))) return;
          const key = keyOf(ctx);
          if (key && ctx.path === "/reset-password") {
            await auditSafely(async () => {
              const query = (ctx.query ?? {}) as Record<string, unknown>;
              const token = typeof body.token === "string" ? body.token : query.token;
              const row = await ctx.context.internalAdapter.findVerificationValue(
                `reset-password:${String(token)}`,
              );
              if (row) pending.set(key, { resetUserId: row.value });
            });
          }
          if (key && ctx.path === "/change-password") {
            // Read the user now: the change may end sessions before the after hook.
            await auditSafely(async () => {
              const session = await getSessionFromCtx(ctx);
              const me = session?.user as { id: string; orgId: string } | undefined;
              if (me) pending.set(key, { changer: { id: me.id, orgId: me.orgId } });
            });
          }
          const pw = body.newPassword;
          if (typeof pw === "string") {
            const problem = await passwords.check(pw);
            if (problem) throw passwordRejected(problem);
          }
          if (ctx.path === "/change-password") {
            // A password change always ends the user's other sessions (AC-10).
            return { context: { body: { ...body, revokeOtherSessions: true } } };
          }
          return;
        }
        if (ctx.path === "/two-factor/enable" || WEAKENS_TWO_FACTOR.has(ctx.path)) {
          // Hooks run before the endpoint's own session middleware, so read it here.
          const session = await getSessionFromCtx(ctx);
          const user = session?.user as
            { id: string; orgId: string; twoFactorEnabled?: boolean | null } | undefined;
          if (!user) return; // Better Auth answers 401
          const key = keyOf(ctx);
          if (key) pending.set(key, { changer: { id: user.id, orgId: user.orgId } });
          if (ctx.path === "/two-factor/enable" && user.twoFactorEnabled) {
            // Re-enrolling would swap the secret without proof of the current one.
            throw new APIError("CONFLICT", {
              code: "TWO_FACTOR_ALREADY_ENABLED",
              message: "Two factor is already on",
            });
          }
          if (ctx.path === "/two-factor/disable") {
            const row = await loadUser(db, user.id, user.orgId);
            if (!row || mfaRequired(row.role)) {
              throw new APIError("FORBIDDEN", {
                code: "MFA_REQUIRED_FOR_ROLE",
                message: "Your role requires two factor sign in",
              });
            }
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (ctx.path === "/sign-in/email" && typeof body.email === "string") {
          if (isApiError(returned)) {
            if (returned.statusCode === 401) {
              const { locked } = await lockout.recordFailure(body.email);
              log(locked ? "auth.locked" : "auth.sign_in_failed", { step: "password" });
              // An unknown email writes no row: no org, and the email is personal data.
              // Not awaited: the answer must not take longer for an email that has an account.
              const email = body.email;
              const write = auditSafely(async () => {
                const known = await userByEmail(email);
                if (known) {
                  await auditAuth(
                    "auth.sign_in_failed",
                    known,
                    { reason: "password", locked },
                    false,
                  );
                }
              });
              background.add(write);
            }
            return;
          }
          const user = (
            returned as {
              user?: { id: string; orgId?: string; twoFactorEnabled?: boolean };
            }
          )?.user;
          // With two factor on, the password alone doesn't complete the sign in.
          if (user && !user.twoFactorEnabled) {
            await lockout.clear(body.email);
            log("auth.sign_in", { userId: user.id });
            const orgId = user.orgId;
            if (orgId) {
              await auditSafely(() => auditAuth("auth.sign_in", { id: user.id, orgId }, {}, true));
            }
          }
          return;
        }
        if (TWO_FACTOR_STEP.has(ctx.path)) {
          if (isApiError(returned)) {
            // A wrong code leaves the pending row in place, so the cookie still names the user.
            const email = (await pendingTwoFactorUser(ctx))?.email;
            if (email && returned.statusCode === 401) {
              const { locked } = await lockout.recordFailure(email);
              log(locked ? "auth.locked" : "auth.sign_in_failed", { step: "two_factor" });
              await auditSafely(async () => {
                const known = await userByEmail(email);
                if (known)
                  await auditAuth("auth.sign_in_failed", known, { reason: "code", locked }, false);
              });
            }
            return;
          }
          const step = keyOf(ctx) ? pending.get(keyOf(ctx)!) : undefined;
          if (step?.enroll) {
            // Signed in and turning two factor on, not a sign in.
            const me = step.enroll;
            await auditSafely(() => auditAuth("user.two_factor_enabled", me, {}, true));
            return;
          }
          // On success Better Auth has already consumed the pending row, so take the
          // user from the response instead (AC-8: a good sign in clears the count).
          const user = (returned as { user?: { id: string; email?: string } } | undefined)?.user;
          if (!user?.email) return;
          await lockout.clear(user.email);
          log("auth.sign_in", { step: "two_factor", userId: user.id });
          // Only the sign in step is a sign in (not a signed in user checking a code).
          if (step?.signIn) {
            const signedIn = user.email;
            await auditSafely(async () => {
              const known = await userByEmail(signedIn);
              if (known) await auditAuth("auth.sign_in", known, {}, true);
            });
          }
          return;
        }
        if (WEAKENS_TWO_FACTOR.has(ctx.path) && !isApiError(returned)) {
          const action = WEAKENS_TWO_FACTOR.get(ctx.path)!;
          const me = keyOf(ctx) ? pending.get(keyOf(ctx)!)?.changer : undefined;
          if (me) await auditSafely(() => auditAuth(action, me, {}, true));
          return;
        }
        if (ctx.path === "/change-password" && !isApiError(returned)) {
          const me = keyOf(ctx) ? pending.get(keyOf(ctx)!)?.changer : undefined;
          if (me) await auditSafely(() => auditAuth("user.password_changed", me, {}, true));
          return;
        }
        if (ctx.path === "/reset-password" && !isApiError(returned)) {
          const userId = keyOf(ctx) ? pending.get(keyOf(ctx)!)?.resetUserId : undefined;
          if (!userId) return;
          try {
            const [row] = await db.authDb
              .select({ id: s.authUser.id, orgId: s.authUser.orgId })
              .from(s.authUser)
              .where(eq(s.authUser.id, userId));
            if (!row) return;
            await auditAuth("user.password_reset", row, {}, false);
            await endOtherLinks(row);
          } catch {
            // The password is already changed; the older links run out by themselves.
            log("auth.reset_cleanup_failed", { userId });
          }
        }
      }),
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
