import { z } from "zod";
import { parseEnv } from "@pns/shared";
import { setupRoles } from "../roles";
import { migratorUrl } from "./env";

const env = parseEnv(
  z.object({
    DATABASE_APP_PASSWORD: z.string().min(16),
    DATABASE_RELAY_PASSWORD: z.string().min(16),
    DATABASE_AUTH_PASSWORD: z.string().min(16),
  }),
);

setupRoles(migratorUrl(), {
  appPassword: env.DATABASE_APP_PASSWORD,
  relayPassword: env.DATABASE_RELAY_PASSWORD,
  authPassword: env.DATABASE_AUTH_PASSWORD,
}).then(
  () => console.error("db:roles: pns_app, pns_relay and pns_auth can log in"),
  (error: unknown) => {
    console.error("db:roles failed:", error instanceof Error ? error.message : "unknown error");
    process.exit(1);
  },
);
