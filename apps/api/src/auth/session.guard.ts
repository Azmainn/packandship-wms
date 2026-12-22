import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { resolveScope, schema as s, withBootstrapScope, type Database } from "@pns/db";
import { mfaRequired } from "@pns/domain";
import { fromNodeHeaders } from "better-auth/node";
import { eq } from "drizzle-orm";
import type { Response } from "express";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
import { SESSION_COOKIE, type Auth } from "./auth";
import { ALLOW_WITHOUT_MFA, IS_PUBLIC } from "./decorators";
import type { AuthedRequest } from "./request-auth";
import { sessionOverLimit } from "./session-policy";
import { AUTH } from "./tokens";

const unauthenticated = () => new ApiError(401, "UNAUTHENTICATED", "Sign in to continue");
const expired = () =>
  new ApiError(401, "SESSION_EXPIRED", "Your session has ended. Sign in again.");

/**
 * The one place a session becomes a tenant scope (spec 0004, request flow). Runs on
 * every `/api/v1` route not marked `@Public()`:
 * 1. reads the session through Better Auth (no cookie: 401 UNAUTHENTICATED; ended: SESSION_EXPIRED);
 * 2. in one short bootstrap transaction loads the user, checks status, builds the scope;
 * 3. enforces the role's session limit from sign in time, and the two factor gate.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  readonly #log = new Logger("Auth");

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<AuthedRequest>();
    const res = http.getResponse<Response>();
    const hasCookie = (req.headers.cookie ?? "").includes(`${SESSION_COOKIE}=`);
    if (!hasCookie) throw unauthenticated();

    const { headers, response: found } = await this.auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
      returnHeaders: true,
    });
    if (!found) throw expired();
    // A renewed client session sends its new cookie back.
    for (const cookie of headers.getSetCookie()) res.append("set-cookie", cookie);

    const user = found.user as typeof found.user & { orgId: string; twoFactorEnabled?: boolean };
    const loaded = await withBootstrapScope(this.db, user.orgId, async (tx) => {
      const [row] = await tx
        .select({ orgId: s.users.orgId, role: s.users.role, status: s.users.status })
        .from(s.users)
        .where(eq(s.users.id, user.id));
      if (!row || row.orgId !== user.orgId || row.status !== "active") return null;
      return { row, scope: await resolveScope(tx, user.id) };
    });
    if (!loaded) {
      // Not active (or no longer in this org): end every session the user has.
      await this.db.authDb.delete(s.authSession).where(eq(s.authSession.userId, user.id));
      this.#log.warn({ event: "auth.session_refused", userId: user.id });
      throw unauthenticated();
    }

    const role = loaded.row.role;
    if (sessionOverLimit(role, new Date(found.session.createdAt))) {
      await this.db.authDb.delete(s.authSession).where(eq(s.authSession.id, found.session.id));
      throw expired();
    }

    const mfa = { required: mfaRequired(role), enabled: user.twoFactorEnabled === true };
    if (mfa.required && !mfa.enabled) {
      if (!this.reflector.getAllAndOverride<boolean>(ALLOW_WITHOUT_MFA, targets)) {
        throw new ApiError(403, "MFA_ENROLLMENT_REQUIRED", "Set up two factor sign in first");
      }
    }

    req.pnsAuth = {
      userId: user.id,
      orgId: user.orgId,
      role,
      sessionId: found.session.id,
      scope: loaded.scope,
      mfa,
    };
    return true;
  }
}
