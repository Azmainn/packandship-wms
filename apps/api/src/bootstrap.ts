import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { toNodeHandler } from "better-auth/node";
import { raw, type NextFunction, type Request, type Response } from "express";
import { ALLOWED_AUTH_PATHS, TRUST_DEVICE_COOKIE, type Auth } from "./auth/auth";
import { CLIENT_IP_HEADER, ClientAddress } from "./auth/client-address";
import { AUTH } from "./auth/tokens";
import type { ApiEnv } from "./config/env";
import { logSettings, requestLogger } from "./observability/logging";

const ALLOWED: ReadonlySet<string> = new Set(ALLOWED_AUTH_PATHS);

/** The largest real body is a password change, well under 1 KB. */
const AUTH_BODY_LIMIT = "20kb";
const BODY_LIMIT = "1mb";

/** HTTP settings shared by `main.ts` and the e2e tests, so tests run the real app shape. */
export function configureApp(app: NestExpressApplication): INestApplication {
  const config: ConfigService<ApiEnv, true> = app.get(ConfigService);
  // Same origin proxy: the browser reaches /api/* through the web app (spec 0001).
  app.setGlobalPrefix("api");
  app.set("trust proxy", config.get("TRUST_PROXY", { infer: true }));
  app.disable("x-powered-by");
  // One JSON line per request, first, so Better Auth's routes are logged too (spec 0007).
  app.use(requestLogger(logSettings(config)));
  // Answers hold personal data and stations are shared: nothing keeps a copy.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("cache-control", "no-store");
    next();
  });
  // Better Auth owns /api/auth/*. Mounted before the JSON body parser, which would
  // consume the body it reads. The visitor's address comes from `ClientAddress`; any
  // copy of our IP header the visitor sent is replaced.
  const authHandler = toNodeHandler(app.get<Auth>(AUTH));
  const clientAddress = app.get(ClientAddress);
  // Better Auth reads a body of any size, so it is read here, with a cap, first.
  const readBody = raw({ type: () => true, limit: AUTH_BODY_LIMIT, inflate: false });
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
    req.headers[CLIENT_IP_HEADER] = clientAddress.of(req);
    if (req.headers.cookie) {
      req.headers.cookie = req.headers.cookie
        .split(";")
        .filter((pair) => pair.split("=")[0]?.trim() !== TRUST_DEVICE_COOKIE)
        .join(";");
    }
    readBody(req, res, (error?: unknown) => {
      if (error) {
        const tooLarge = (error as { status?: number }).status === 413;
        res.status(tooLarge ? 413 : 400).json({
          code: tooLarge ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST",
          message: tooLarge ? "The request is too large" : "Malformed request",
        });
        return;
      }
      // No body stays no body: Better Auth would try to read an empty string.
      if (Buffer.isBuffer(req.body))
        req.body = req.body.length > 0 ? req.body.toString("utf8") : undefined;
      // Whatever else it throws: unhandled, that would end the process.
      authHandler(req, res).catch(next);
    });
  });
  // A store's message is read as plain bytes, with the same cap: its signature is of those, and
  // nothing looks inside before it was checked (spec 0026 AC-1).
  app.use("/api/hooks", raw({ type: () => true, limit: BODY_LIMIT, inflate: false }));
  // Body size cap; rawBody is kept for webhook signature checks (CLAUDE.md rule 11).
  app.useBodyParser("json", { limit: BODY_LIMIT });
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
