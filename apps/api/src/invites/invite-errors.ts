import { ApiError } from "../common/errors";

export const notAllowed = () =>
  new ApiError(403, "INVITE_NOT_ALLOWED", "You can't send this invite");
/** The invite names a client that is archived (spec 0024 AC-8). */
export const clientArchived = () =>
  new ApiError(422, "CLIENT_ARCHIVED", "This client is archived", { field: "clientIds" });
export const tooManyInvites = (message: string) => new ApiError(429, "TOO_MANY_INVITES", message);
export const invalidInvite = () =>
  new ApiError(410, "INVITE_INVALID", "This invite is no longer valid");

/** The SQLSTATE behind a query error (Drizzle wraps pg's error in `cause`). */
export function pgError(e: unknown): { code?: string; constraint?: string } | undefined {
  for (let cur = e as { code?: unknown; constraint?: unknown; cause?: unknown } | undefined; cur;) {
    if (typeof cur.code === "string") {
      return {
        code: cur.code,
        ...(typeof cur.constraint === "string" ? { constraint: cur.constraint } : {}),
      };
    }
    cur = cur.cause as typeof cur;
  }
  return undefined;
}

/** Refusal raised by the `app.auth_*` functions (migration 0006). */
const AUTH_FN_REFUSED = "PA001";

/**
 * Two invites for one new email at the same moment: both looked the email up before
 * either committed, so the second insert hits a unique email (the users row or the
 * auth user). Worth one retry from the lookup, which then finds the account.
 */
export function isNewEmailRace(e: unknown): boolean {
  const err = pgError(e);
  return (
    err?.code === "23505" &&
    (err.constraint === "users_email_key" || err.constraint === "user_email_key")
  );
}

/**
 * The email already has an open invite. The inviter's own open invites were just
 * revoked, so this one is outside their scope and row level security hid it.
 */
export function isOpenInviteElsewhere(e: unknown): boolean {
  const err = pgError(e);
  return err?.code === "23505" && err.constraint === "invites_one_open_per_user";
}

/** The `app.auth_*` functions said no (wrong org, a closed invite). */
export const isRefusedByAuth = (e: unknown): boolean => pgError(e)?.code === AUTH_FN_REFUSED;

export const emailFailed = () =>
  new ApiError(502, "EMAIL_SEND_FAILED", "The email could not be sent. Try resending.");
