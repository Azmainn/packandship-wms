import { EnvError, parseEnv } from "@pns/shared";
import { z } from "zod";

const parsed = parseEnv(
  z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    /** Private URL of the API; the browser never sees it. Required for production builds. */
    API_INTERNAL_URL: z.url().optional(),
  }),
);
// `next build` runs as production: a missing URL would bake localhost into the rewrite.
if (parsed.NODE_ENV === "production" && !parsed.API_INTERNAL_URL) {
  throw new EnvError([{ name: "API_INTERNAL_URL", problem: "missing" }]);
}

/** Server-only env for the web app. Parsed when next.config loads, so a bad value stops the boot. */
export const webEnv = { API_INTERNAL_URL: parsed.API_INTERNAL_URL ?? "http://localhost:4000" };
