import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { toNodeHandler } from "better-auth/node";
import type { NextFunction, Request, Response } from "express";
import { ALLOWED_AUTH_PATHS, CLIENT_IP_HEADER, type Auth } from "./auth/auth";
import { AUTH } from "./auth/tokens";
import type { ApiEnv } from "./config/env";
import { logSettings, requestLogger } from "./observability/logging";

const ALLOWED: ReadonlySet<string> = new Set(ALLOWED_AUTH_PATHS);

/** HTTP settings shared by `main.ts` and the e2e tests, so tests run the real app shape. */
export function configureApp(app: NestExpressApplication): INestApplication {
  const config: ConfigService<ApiEnv, true> = app.get(ConfigService);
  // Same origin proxy: the browser reaches /api/* through the web app (spec 0001).
  app.setGlobalPrefix("api");
  app.set("trust proxy", config.get("TRUST_PROXY", { infer: true }));
  app.disable("x-powered-by");
  // One JSON line per request, first, so Better Auth's routes are logged too (spec 0007).
  app.use(requestLogger(logSettings(config)));
  // Better Auth owns /api/auth/*. Mounted before the JSON body parser, which would
  // consume the body it reads. Express resolves the client IP (TRUST_PROXY hops);
  // any client sent copy of our IP header is replaced.
  const authHandler = toNodeHandler(app.get<Auth>(AUTH));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!req.originalUrl.startsWith("/api/auth/")) return next();
    res.setHeader("referrer-policy", "no-referrer");
    // Our allow list, checked before Better Auth sees the request: its own
    // `disabledPaths` doesn't cover routes with parameters (e.g. /callback/:id).
    const path = req.originalUrl.slice("/api/auth".length).split("?")[0] ?? "";
    if (!ALLOWED.has(path)) {
      res.status(404).json({ code: "NOT_FOUND", message: "Not found" });
      return;
    }
    // Better Auth builds a URL from these two and throws when it can't.
    const proto = req.headers["x-forwarded-proto"] ?? "http";
    if (!URL.canParse(`${String(proto)}://${req.headers.host ?? ""}`)) {
      res.status(400).json({ code: "BAD_REQUEST", message: "Malformed request" });
      return;
    }
    req.headers[CLIENT_IP_HEADER] = req.ip ?? "";
    // Whatever else it throws: unhandled, that would end the process.
    authHandler(req, res).catch(next);
  });
  // Body size cap; rawBody is kept for webhook signature checks (CLAUDE.md rule 11).
  app.useBodyParser("json", { limit: "1mb" });
  app.enableShutdownHooks();
  // CORS stays disabled: one origin, no cross-site API calls.
  return app;
}

/** Opens the port, on every address or only on `LISTEN_HOST` (spec 0007 AC-19). */
export async function listen(
  app: INestApplication,
  config: ConfigService<ApiEnv, true>,
): Promise<void> {
  const port = config.get("PORT", { infer: true });
  const host = config.get("LISTEN_HOST", { infer: true });
  await (host ? app.listen(port, host) : app.listen(port));
}
