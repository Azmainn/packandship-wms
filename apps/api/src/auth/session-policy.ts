import { isStaff, mfaRequired, type Role } from "@pns/domain";

// Roles, their kind and the two factor rule live in the policy module (spec 0005).
export { isStaff, mfaRequired, type Role };

const HOUR = 3_600_000;
/** Staff sessions end this long after sign in, whatever the activity (AC-7). */
export const STAFF_SESSION_MS = 12 * HOUR;
/** No session lives longer than this after sign in, renewals included (AC-7). */
export const MAX_SESSION_MS = 30 * 24 * HOUR;
/** Client sessions: Better Auth's sliding expiry (`session.expiresIn`). */
export const CLIENT_SESSION_SECONDS = 7 * 24 * 3600;
export const SESSION_UPDATE_AGE_SECONDS = 24 * 3600;

/**
 * Whether a session is past its role's limit, measured from sign in (`created_at`),
 * never from `expires_at`, which renewal moves. Uses the user's current role.
 */
export function sessionOverLimit(role: Role, createdAt: Date, now: Date = new Date()): boolean {
  const age = now.getTime() - createdAt.getTime();
  if (age >= MAX_SESSION_MS) return true;
  return isStaff(role) && age >= STAFF_SESSION_MS;
}
