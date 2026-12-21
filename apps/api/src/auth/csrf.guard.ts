import { type CanActivate, type ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import { ApiError } from "../common/errors";
import type { ApiEnv } from "../config/env";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Origin and Fetch Metadata check from spec 0001 (AC-14), for every state changing
 * `/api/v1` request. `Sec-Fetch-Site` must be `same-origin`; without it, `Origin`
 * must be the web origin. A request with neither is refused. Better Auth's own
 * routes run their own check.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  readonly #origin: string;

  constructor(@Inject(ConfigService) config: ConfigService<ApiEnv, true>) {
    this.#origin = new URL(config.get("WEB_ORIGIN", { infer: true })).origin;
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE.has(req.method)) return true;
    const site = req.headers["sec-fetch-site"];
    if (typeof site === "string") {
      if (site === "same-origin") return true;
    } else if (req.headers.origin === this.#origin) {
      return true;
    }
    throw new ApiError(403, "CSRF_ORIGIN_REJECTED", "Request origin not allowed");
  }
}
