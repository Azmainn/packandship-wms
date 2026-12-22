import { z } from "zod";
import { ACTIONS, ROLES, type Action } from "@pns/domain";

/**
 * Shapes of `GET /api/v1/me`, `/users`, `/invites` and `/invites/options` (specs 0004
 * and 0005). The API parses its answer with them and the web parses it again. Strict,
 * so an extra field fails on both sides.
 */
const role = z.enum(ROLES);

export const meSchema = z.strictObject({
  id: z.uuid(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  role,
  orgId: z.uuid(),
  clientIds: z.union([z.array(z.uuid()), z.literal("all")]),
  mfa: z.strictObject({ required: z.boolean(), enabled: z.boolean() }),
  /** What the server lets this role do (spec 0005). The UI hides the rest; the API decides. */
  permissions: z.array(z.enum(ACTIONS as [Action, ...Action[]])),
  visibility: z.strictObject({ money: z.string(), customer: z.string() }),
});

export const userListSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      name: z.string(),
      email: z.string(),
      role,
      status: z.enum(["invited", "active", "disabled", "archived"]),
      mfaEnabled: z.boolean(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

const inviteStatusSchema = z.enum(["pending", "sent", "accepted", "revoked", "expired"]);

export const inviteListSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      email: z.string(),
      name: z.string(),
      role,
      kind: z.enum(["invite", "recovery"]),
      clientIds: z.array(z.uuid()),
      status: inviteStatusSchema,
      expiresAt: z.iso.datetime(),
      sentAt: z.iso.datetime().nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

const option = z.strictObject({ id: z.uuid(), code: z.string(), name: z.string() });
export const inviteOptionsSchema = z.strictObject({
  clients: z.array(option),
  warehouses: z.array(option),
});

export type Me = z.infer<typeof meSchema>;
export type UserList = z.infer<typeof userListSchema>;
export type InviteStatus = z.infer<typeof inviteStatusSchema>;
export type InviteList = z.infer<typeof inviteListSchema>;
export type InviteOptions = z.infer<typeof inviteOptionsSchema>;
