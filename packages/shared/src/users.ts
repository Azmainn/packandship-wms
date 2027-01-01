import { z } from "zod";
// The web loads this file: domain values come from the browser part only.
import { ROLES } from "@pns/domain/browser";

/**
 * Shapes of `GET /api/v1/me`, `/users`, `/invites` and `/invites/options` (specs 0004
 * and 0005). The API parses its answer with them and the web parses it again.
 *
 * Every answer's shape is a plain `z.object`: parsing drops a field the shape does not
 * name. So in the API an unnamed field never leaves, and a web app older than the API
 * (they deploy one after the other) does not fail on a new field. A new role or status is
 * different: the older web refuses it, so ship the web that knows it first.
 */
const role = z.enum(ROLES);

// The database's CHECK constraints are built from these two.
export const USER_STATUSES = ["invited", "active", "disabled", "archived"] as const;
export const INVITE_KINDS = ["invite", "recovery"] as const;

/** Password length (spec 0004), for the form and the server's own check. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export const meSchema = z.object({
  id: z.uuid(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  role,
  orgId: z.uuid(),
  clientIds: z.union([z.array(z.uuid()), z.literal("all")]),
  mfa: z.object({ required: z.boolean(), enabled: z.boolean() }),
  /**
   * What the server lets this role do (spec 0005). The UI hides the rest; the API decides.
   * Any name, because a web app older than the API must not fail on a new one.
   */
  permissions: z.array(z.string()),
  visibility: z.object({
    money: z.enum(["platform", "three_pl", "client_price"]),
    customer: z.enum(["full", "masked"]),
  }),
});

/** One person, as `GET /users` lists them and the commands of spec 0024 answer. */
export const userSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  role,
  status: z.enum(USER_STATUSES),
  mfaEnabled: z.boolean(),
  /**
   * Whom they may see, only for a caller with every client who may manage users: the edit
   * dialog starts from it. Absent for anyone else.
   */
  clientIds: z.array(z.uuid()).optional(),
  warehouseIds: z.array(z.uuid()).optional(),
});

/** `PATCH /users/:id`: the role and the whole new access, saved together (spec 0024 AC-5). */
export const userChangeInputSchema = z.strictObject({
  role,
  clientIds: z.array(z.uuid()).max(100),
  warehouseIds: z.array(z.uuid()).max(100),
});

export const userListSchema = z.object({
  items: z.array(userSchema),
  nextCursor: z.string().nullable(),
});

const inviteStatusSchema = z.enum(["pending", "sent", "accepted", "revoked", "expired"]);

export const inviteListSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      email: z.string(),
      name: z.string(),
      role,
      kind: z.enum(INVITE_KINDS),
      clientIds: z.array(z.uuid()),
      status: inviteStatusSchema,
      expiresAt: z.iso.datetime(),
      sentAt: z.iso.datetime().nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

/** Open invites that keep another client from inviting the same person, for admins (spec 0010). */
export const blockingInvitesSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      email: z.string(),
      name: z.string(),
      role,
      status: inviteStatusSchema.extract(["pending", "sent", "expired"]),
      /** The clients the open invite is for. */
      clients: z.array(z.object({ id: z.uuid(), name: z.string() })),
      /** Each client that tried, the newest try first. */
      attempts: z.array(
        z.object({
          clientId: z.uuid(),
          clientName: z.string(),
          count: z.number().int().positive(),
          lastAt: z.iso.datetime(),
          lastRole: role,
          lastBy: z.object({ name: z.string(), email: z.string() }),
        }),
      ),
    }),
  ),
  /** True when only the 50 most recent are in `items`. */
  truncated: z.boolean(),
});

const option = z.object({ id: z.uuid(), code: z.string(), name: z.string() });
export const inviteOptionsSchema = z.object({
  clients: z.array(option),
  warehouses: z.array(option),
});

export type Me = z.infer<typeof meSchema>;
export type User = z.infer<typeof userSchema>;
export type UserChangeInput = z.infer<typeof userChangeInputSchema>;
export type UserList = z.infer<typeof userListSchema>;
export type InviteStatus = z.infer<typeof inviteStatusSchema>;
export type InviteList = z.infer<typeof inviteListSchema>;
export type BlockingInvites = z.infer<typeof blockingInvitesSchema>;
export type InviteOptions = z.infer<typeof inviteOptionsSchema>;
