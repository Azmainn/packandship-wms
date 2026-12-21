import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { can, type Action } from "@pns/domain";
import { ApiError } from "../common/errors";
import { CAN, IS_PUBLIC } from "./decorators";
import type { AuthedRequest } from "./request-auth";

/** The matched route pattern, e.g. `POST /api/v1/invites/:id/resend` (never ids or query). */
function routeOf(req: AuthedRequest): string {
  const pattern = (req.route as { path?: unknown } | undefined)?.path;
  const path = typeof pattern === "string" ? `${req.baseUrl}${pattern}` : "(unknown)";
  return `${req.method} ${path}`;
}

/**
 * The central deny by default check (spec 0005 AC-3). Runs after the session guard:
 * the route's `@Can` action must list the caller's role, or the request ends here
 * with 403 before the handler (and any write) runs.
 */
@Injectable()
export class PolicyGuard implements CanActivate {
  readonly #log = new Logger("Authz");

  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const action = this.reflector.getAllAndOverride<Action | undefined>(CAN, targets);
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const auth = req.pnsAuth;
    // No session here means a route the session guard let through: treat as refused.
    if (auth && action && can(auth.role, action)) return true;
    this.#log.warn({
      event: "authz.denied",
      userId: auth?.userId ?? null,
      role: auth?.role ?? null,
      action: action ?? null,
      route: routeOf(req),
    });
    throw new ApiError(403, "FORBIDDEN", "Not allowed");
  }
}
