import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { TerminusModule } from "@nestjs/terminus";
import { AuthModule } from "./auth/auth.module";
import { validateApiEnv } from "./config/env";
import { HealthController } from "./health/health.controller";
import { InfraModule } from "./infra.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateApiEnv }),
    InfraModule,
    AuthModule,
    TerminusModule.forRoot({ logger: false }),
  ],
  controllers: [HealthController],
})
export class AppModule {}
