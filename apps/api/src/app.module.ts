import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { LoggerModule } from "nestjs-pino";
import { TerminusModule } from "@nestjs/terminus";
import { AuditModule } from "./audit/audit.module";
import { AuthModule } from "./auth/auth.module";
import { ChannelsModule } from "./channels/channels.module";
import { ClientsModule } from "./clients/clients.module";
import { ApiErrorFilter } from "./common/error.filter";
import { validateApiEnv, type ApiEnv } from "./config/env";
import { HealthController } from "./health/health.controller";
import { ImportsModule } from "./imports/imports.module";
import { InfraModule } from "./infra.module";
import { InvitesModule } from "./invites/invites.module";
import { logSettings, loggerParams } from "./observability/logging";
import { OrdersModule } from "./orders/orders.module";
import { SkusModule } from "./skus/skus.module";
import { StockModule } from "./stock/stock.module";
import { UsersModule } from "./users/users.module";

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
    InvitesModule,
    UsersModule,
    AuditModule,
    ClientsModule,
    ChannelsModule,
    SkusModule,
    OrdersModule,
    ImportsModule,
    StockModule,
    TerminusModule.forRoot({ logger: false }),
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: ApiErrorFilter }],
})
export class AppModule {}
