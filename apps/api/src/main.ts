import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { configureApp } from "./bootstrap";
import type { ApiEnv } from "./config/env";

async function main() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  configureApp(app);
  const config: ConfigService<ApiEnv, true> = app.get(ConfigService);
  await app.listen(config.get("PORT", { infer: true }));
}

main().catch((err: unknown) => {
  // Env errors name variables only; anything else prints its message, never the env.
  console.error(err instanceof Error ? err.message : "api failed to start");
  process.exit(1);
});
