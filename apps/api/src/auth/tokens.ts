/** Nest injection tokens for the auth module (spec 0004). */
export const AUTH = Symbol("AUTH");
export const MAILER = Symbol("MAILER");
export const LOCKOUT = Symbol("LOCKOUT");
export const PASSWORDS = Symbol("PASSWORDS");
/** `{ max, windowMs }` for the public invite routes (10 per 15 minutes per IP). */
export const PUBLIC_LIMIT = Symbol("PUBLIC_LIMIT");
