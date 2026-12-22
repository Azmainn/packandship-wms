import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { SentryGlobalFilter } from "@sentry/nestjs/setup";
import { LoggerModule } from "nestjs-pino";
import { TerminusModule } from "@nestjs/terminus";
import { AuthModule } from "./auth/auth.module";
import { ClientsModule } from "./clients/clients.module";
import { validateApiEnv, type ApiEnv } from "./config/env";
import { HealthController } from "./health/health.controller";
import { InfraModule } from "./infra.module";
import { logSettings, loggerParams } from "./observability/logging";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateApiEnv }),
    // JSON request and app logs with secrets and customer details redacted (spec 0007).
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<ApiEnv, true>) => loggerParams(logSettings(config)),
    }),
    InfraModule,
    AuthModule,
    ClientsModule,
    TerminusModule.forRoot({ logger: false }),
  ],
  controllers: [HealthController],
  // Unexpected errors (not HttpExceptions) go to Sentry when it is started; the
  // answer is Nest's usual one (spec 0007, AC-9).
  providers: [{ provide: APP_FILTER, useClass: SentryGlobalFilter }],
})
export class AppModule {}
