import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgSchema,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { citext, id, inList, timestamps } from "./columns";
import { organizations, users } from "./tenancy";

/**
 * Better Auth's tables (spec 0004), in their own schema outside tenant row level
 * security: only the auth path reads them. Property names are the field names
 * Better Auth uses (`emailVerified`, `userId`, ...), so its Drizzle adapter maps
 * them directly; the columns are snake_case.
 */
export const auth = pgSchema("auth");

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** `id` equals `public.users.id`; rows are written only by our invite code. */
export const authUser = auth.table(
  "user",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    email: citext("email").notNull().unique("user_email_key"),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    // Same person, same org as our users row: an org can't drift between the two.
    foreignKey({
      name: "user_users_fk",
      columns: [t.id, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
  ],
);

export const authSession = auth.table(
  "session",
  {
    id: id(),
    token: text("token").notNull().unique("session_token_key"),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    expiresAt: ts("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const authAccount = auth.table(
  "account",
  {
    id: id(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: ts("access_token_expires_at"),
    refreshTokenExpiresAt: ts("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("account_user_id_idx").on(t.userId),
    uniqueIndex("account_provider_account_key").on(t.providerId, t.accountId),
  ],
);

export const authVerification = auth.table(
  "verification",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

export const authTwoFactor = auth.table(
  "two_factor",
  {
    id: id(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    verified: boolean("verified"),
    failedVerificationCount: integer("failed_verification_count"),
    lockedUntil: ts("locked_until"),
  },
  (t) => [uniqueIndex("two_factor_user_id_key").on(t.userId)],
);

export const authRateLimit = auth.table("rate_limit", {
  id: id(),
  key: text("key").notNull().unique("rate_limit_key_key"),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/**
 * Failed sign in steps per submitted email (AC-8). `email_key` is an HMAC of the
 * normalized email, so no plain email is stored and unknown emails count the same.
 */
export const signInLockouts = auth.table("sign_in_lockouts", {
  emailKey: text("email_key").primaryKey(),
  failures: integer("failures").notNull().default(0),
  windowStartedAt: ts("window_started_at").notNull().defaultNow(),
  lockedUntil: ts("locked_until"),
});

export const INVITE_KINDS = ["invite", "recovery"] as const;

/**
 * Email invites and two factor recovery links (spec 0004). Only the SHA256 of the
 * token is stored. `client_ids` is empty for staff; row level security shows an
 * invite only to a scope that can see every one of its clients. The scopes are
 * granted (as `user_scopes` rows) when the invite is accepted, so a replaced invite
 * never leaves stale grants behind.
 */
export const invites = pgTable(
  "invites",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    kind: text("kind", { enum: INVITE_KINDS }).notNull().default("invite"),
    userId: uuid("user_id").notNull(),
    clientIds: uuid("client_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** Staff invites: the warehouses granted on accept (user_scopes rows are written then). */
    warehouseIds: uuid("warehouse_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    invitedBy: uuid("invited_by"),
    tokenHash: text("token_hash").notNull(),
    expiresAt: ts("expires_at").notNull(),
    sentAt: ts("sent_at"),
    acceptedAt: ts("accepted_at"),
    revokedAt: ts("revoked_at"),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "invites_user_fk",
      columns: [t.userId, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "invites_invited_by_fk",
      columns: [t.invitedBy, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    uniqueIndex("invites_token_hash_key").on(t.tokenHash),
    uniqueIndex("invites_one_open_per_user")
      .on(t.userId)
      .where(sql`accepted_at IS NULL AND revoked_at IS NULL`),
    index("invites_org_id_created_at_idx").on(t.orgId, t.createdAt),
    check("invites_kind_check", inList("kind", INVITE_KINDS)),
    // A recovery link restores an account; it never grants anything.
    check(
      "invites_recovery_grants_nothing",
      sql`kind <> 'recovery' OR (cardinality(client_ids) = 0 AND cardinality(warehouse_ids) = 0)`,
    ),
  ],
);
