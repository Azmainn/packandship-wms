import { ROLES, roleKind, scopesFitRole, type Role, type ScopeGrant } from "@pns/domain";
import type { InviteStatus } from "@pns/shared";
import { z } from "zod";
import { ApiError } from "../common/errors";

/** Letters of any script, and the marks real names use (· ・ – and the Persian joiners). */
const NAME_CHARACTERS = /^[\p{L}\p{M}\p{Nd} .,'’()&\-\u00a0\u00b7\u30fb\u2013\u200c\u200d]+$/u;

/**
 * The name opens the mail we send, so it may hold a name and not a message (security
 * audit S-8): short, no link, address, line break or phone number. The answer says which
 * rule it broke. "Pack Station 2" is fine.
 */
export function assertPlainName(name: string): void {
  const problem =
    name.length > 60 || name.split(/\s+/).length > 7
      ? "Use a shorter name: at most 60 characters and 7 words"
      : !NAME_CHARACTERS.test(name) || /\p{M}{4}/u.test(name)
        ? "Use a plain name: letters, digits, spaces and . , ' - ( ) & only"
        : /\.\p{L}{2}/u.test(name)
          ? "Put a space after the full stop in the name"
          : (name.match(/\p{Nd}/gu) ?? []).length > 4
            ? "Use a name with at most 4 digits"
            : null;
  if (problem) throw new ApiError(422, "INVITE_NAME_INVALID", problem);
}

export const inviteInputSchema = z.object({
  email: z.email().max(254),
  name: z.string().trim().min(1).max(120),
  role: z.enum(ROLES),
  clientIds: z.array(z.uuid()).max(100).optional(),
  warehouseIds: z.array(z.uuid()).max(100).optional(),
});
export type InviteInput = z.infer<typeof inviteInputSchema>;

/** Role and scopes agree (spec 0005 AC-12), or 422 naming the field to fix. */
export function assertScopesFit(role: Role, grant: ScopeGrant): void {
  if (scopesFitRole(role, grant)) return;
  const kind = roleKind(role);
  const field =
    kind === "warehouse"
      ? grant.clientIds.length > 0
        ? "clientIds"
        : "warehouseIds"
      : kind === "client"
        ? grant.warehouseIds.length > 0
          ? "warehouseIds"
          : "clientIds"
        : grant.clientIds.length > 0
          ? "clientIds"
          : "warehouseIds";
  throw new ApiError(422, "INVITE_SCOPE_INVALID", "This role needs different scopes", { field });
}

/**
 * The `client_id` of an invite's audit rows (spec 0009 AC-11): the client when the
 * invite names exactly one, else null.
 */
export function auditClientId(clientIds: readonly string[]): string | null {
  const unique = [...new Set(clientIds)];
  return unique.length === 1 ? unique[0]! : null;
}

export function statusOf(row: {
  sentAt: Date | null;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date;
}): InviteStatus {
  if (row.acceptedAt) return "accepted";
  if (row.revokedAt) return "revoked";
  if (row.expiresAt.getTime() <= Date.now()) return "expired";
  return row.sentAt ? "sent" : "pending";
}
