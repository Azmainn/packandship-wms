import type { createAuthMiddleware } from "better-auth/api";

/** What Better Auth hands a hook. */
export type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];
export type Hook = (ctx: HookContext) => Promise<unknown>;

/** An auth user as the audit log needs it: ids only. */
export interface AuthUserRef {
  id: string;
  orgId: string;
}

/** Only the ids: a whole session user also has an email, which `audit` looks up instead. */
export const idsOf = ({ id, orgId }: AuthUserRef): AuthUserRef => ({ id, orgId });

/** The two factor sign in step, and the confirmation of a new enrollment. */
export const TWO_FACTOR_STEPS = [
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
] as const;

/** What the before hook learned about a request that the after hook can't see any more. */
interface Learned {
  /** The two factor sign in step, not a signed in user. */
  signIn?: boolean;
  /** Signed in and turning two factor on. */
  enroll?: AuthUserRef;
  /** Signed in and changing the password or two factor. */
  changer?: AuthUserRef;
  /** Whose reset link this is. */
  resetUserId?: string;
}

// Both hooks get the same Request object. A server side call has none: nothing to remember.
const learned = new WeakMap<object, Learned>();

export function remember(ctx: HookContext, what: Learned): void {
  if (ctx.request) learned.set(ctx.request, what);
}

export const recall = (ctx: HookContext): Learned =>
  (ctx.request && learned.get(ctx.request)) ?? {};

/** The user waiting at the two factor step, from the signed pending cookie. */
export async function pendingTwoFactorUser(ctx: HookContext) {
  const cookie = ctx.context.createAuthCookie("two_factor");
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!identifier) return null;
  const record = await ctx.context.internalAdapter.findVerificationValue(identifier);
  if (!record) return null;
  return ctx.context.internalAdapter.findUserById(record.value);
}
