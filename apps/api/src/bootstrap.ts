import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { ApiEnv } from "./config/env";

/** HTTP settings shared by `main.ts` and the e2e tests, so tests run the real app shape. */
export function configureApp(app: NestExpressApplication): INestApplication {
  const config: ConfigService<ApiEnv, true> = app.get(ConfigService);
  // Same origin proxy: the browser reaches /api/* through the web app (spec 0001).
  app.setGlobalPrefix("api");
  app.set("trust proxy", config.get("TRUST_PROXY", { infer: true }));
  app.disable("x-powered-by");
  // Body size cap; rawBody is kept for webhook signature checks (CLAUDE.md rule 11).
  app.useBodyParser("json", { limit: "1mb" });
  app.enableShutdownHooks();
  // CORS stays disabled: one origin, no cross-site API calls.
  return app;
}
