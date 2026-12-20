import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { TenantScope } from "@pns/db";
import type { Request } from "express";
import type { Role } from "./session-policy";

/**
 * Who is calling, set by the session guard on every authenticated request. Built
 * from the session's user only (CLAUDE.md rule 9), never from the request.
 */
export interface RequestAuth {
  userId: string;
  orgId: string;
  role: Role;
  sessionId: string;
  scope: TenantScope;
  mfa: { required: boolean; enabled: boolean };
}

export type AuthedRequest = Request & { pnsAuth?: RequestAuth };

/** Handler parameter: the caller's `RequestAuth`. Only on routes behind the session guard. */
export const CurrentAuth = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.pnsAuth) throw new Error("CurrentAuth used on a route without a session");
  return req.pnsAuth;
});
