import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { recordAudit, type Database } from "@pns/db";
import { can, type Action } from "@pns/domain";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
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
  // Repeats of the same refusal by the same user within a minute write one row, so a
  // client looping on a refused route can't flood the permanent log (spec 0006).
  readonly #recent = new Map<string, number>();

  #firstInWindow(key: string, now = Date.now()): boolean {
    const last = this.#recent.get(key);
    if (last !== undefined && now - last < 60_000) return false;
    if (this.#recent.size > 10_000) {
      for (const [k, at] of this.#recent) if (now - at >= 60_000) this.#recent.delete(k);
      if (this.#recent.size > 10_000) this.#recent.clear();
    }
    this.#recent.set(key, now);
    return true;
  }

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const action = this.reflector.getAllAndOverride<Action | undefined>(CAN, targets);
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const auth = req.pnsAuth;
    // No session here means a route the session guard let through: treat as refused.
    if (auth && action && can(auth.role, action)) return true;
    const route = routeOf(req);
    this.#log.warn({
      event: "authz.denied",
      userId: auth?.userId ?? null,
      role: auth?.role ?? null,
      action: action ?? null,
      route,
    });
    // Spec 0006 AC-5: a refusal is a security event. It is written in its own
    // transaction (nothing else happens on this request) and a failed write never
    // turns the 403 into something else.
    if (auth && action && this.#firstInWindow(`${auth.userId} ${action} ${route}`)) {
      await this.db
        .withScope(auth.scope, (tx) =>
          recordAudit(tx, {
            action: "authz.denied",
            orgId: auth.orgId,
            details: { action, route },
          }),
        )
        .catch(() => this.#log.error({ event: "audit.write_failed", action: "authz.denied" }));
    }
    throw new ApiError(403, "FORBIDDEN", "Not allowed");
  }
}
