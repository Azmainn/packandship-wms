import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "nestjs-pino";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { configureApp, listen } from "./bootstrap";
import { assertNoDeployVars } from "./deploy/runtime-env";
import { validateApiEnv, type ApiEnv } from "./config/env";
import { initSentry } from "./observability/sentry";

async function main() {
  assertNoDeployVars(process.env);
  // Sentry starts before the app so boot errors are caught too (spec 0007, AC-9).
  initSentry(validateApiEnv(process.env));
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  configureApp(app);
  await listen(app, app.get<ConfigService<ApiEnv, true>>(ConfigService));
}

main().catch((err: unknown) => {
  // Env errors name variables only; anything else prints its message, never the env.
  console.error(err instanceof Error ? err.message : "api failed to start");
  process.exit(1);
});
