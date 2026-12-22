import { Global, Logger, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD, DiscoveryModule } from "@nestjs/core";
import type { Database } from "@pns/db";
import { LogMailer, MemoryMailer, ResendMailer, type Mailer } from "@pns/integrations-email";
import type { ApiEnv } from "../config/env";
import { DATABASE } from "../infra.module";
import { InviteService } from "../invites/invite.service";
import { InvitesController } from "../invites/invites.controller";
import { UsersController } from "../users/users.controller";
import { createAuth } from "./auth";
import { CsrfGuard } from "./csrf.guard";
import { Lockout } from "./lockout";
import { MeController } from "./me.controller";
import { PasswordPolicy } from "./password-policy";
import { AuditController } from "../audit/audit.controller";
import { PolicyGuard } from "./policy.guard";
import { RoutePolicyCheck } from "./route-policy.check";
import { SessionGuard } from "./session.guard";
import { AUTH, LOCKOUT, MAILER, PASSWORDS, PUBLIC_LIMIT } from "./tokens";

type Config = ConfigService<ApiEnv, true>;

/** Sign in, sessions, two factor and invites (spec 0004). */
@Global()
@Module({
  imports: [DiscoveryModule],
  controllers: [MeController, InvitesController, UsersController, AuditController],
  providers: [
    {
      provide: MAILER,
      inject: [ConfigService],
      useFactory: (config: Config): Mailer => {
        const logger = new Logger("Mail");
        switch (config.get("MAIL_TRANSPORT", { infer: true })) {
          case "resend":
            return new ResendMailer({
              apiKey: config.get("RESEND_API_KEY", { infer: true }) ?? "",
              from: config.get("EMAIL_FROM", { infer: true }) ?? "",
            });
          case "memory":
            return new MemoryMailer();
          case "log":
            return new LogMailer((line) => logger.log(line));
        }
      },
    },
    {
      provide: PASSWORDS,
      useFactory: () => {
        const logger = new Logger("Auth");
        return new PasswordPolicy({
          onUnavailable: () => logger.warn({ event: "auth.breach_check_unavailable" }),
        });
      },
    },
    {
      provide: LOCKOUT,
      inject: [DATABASE, ConfigService],
      useFactory: (db: Database, config: Config) =>
        new Lockout(db.authDb, config.get("BETTER_AUTH_SECRET", { infer: true })),
    },
    {
      provide: AUTH,
      inject: [DATABASE, MAILER, PASSWORDS, LOCKOUT, ConfigService],
      useFactory: (
        db: Database,
        mailer: Mailer,
        passwords: PasswordPolicy,
        lockout: Lockout,
        config: Config,
      ) => {
        const logger = new Logger("Auth");
        const webOrigin = new URL(config.get("WEB_ORIGIN", { infer: true })).origin;
        return createAuth({
          db,
          mailer,
          passwords,
          lockout,
          log: (event, meta) => logger.log({ event, ...meta }),
          settings: {
            secret: config.get("BETTER_AUTH_SECRET", { infer: true }),
            baseURL: config.get("BETTER_AUTH_URL", { infer: true }) ?? webOrigin,
            webOrigin,
            argon2: {
              memoryCost: config.get("ARGON2_MEMORY_KIB", { infer: true }),
              timeCost: config.get("ARGON2_ITERATIONS", { infer: true }),
              parallelism: config.get("ARGON2_PARALLELISM", { infer: true }),
            },
            rateLimit:
              config.get("AUTH_RATE_LIMIT", { infer: true }) ??
              config.get("NODE_ENV", { infer: true }) !== "test",
          },
        });
      },
    },
    {
      provide: PUBLIC_LIMIT,
      inject: [ConfigService],
      useFactory: (config: Config) => ({
        max: config.get("PUBLIC_RATE_LIMIT_MAX", { infer: true }) ?? 10,
        windowMs: 15 * 60_000,
      }),
    },
    InviteService,
    // Order matters: the origin check runs before the session is read.
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    // Then the central policy (spec 0005): the route's action must list the role.
    { provide: APP_GUARD, useClass: PolicyGuard },
    RoutePolicyCheck,
  ],
  exports: [AUTH, MAILER, PASSWORDS, LOCKOUT, InviteService],
})
export class AuthModule {}
