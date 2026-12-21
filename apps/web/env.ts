import { DEPLOY_ENVS, EnvError, parseEnv, releaseOf } from "@pns/shared";
import { z } from "zod";

const parsed = parseEnv(
  z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DEPLOY_ENV: z.enum(DEPLOY_ENVS).default("development"),
    RENDER_GIT_COMMIT: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/)
      .optional(),
    /** Private URL of the API; the browser never sees it. Required for production builds. */
    API_INTERNAL_URL: z.url().optional(),
    /**
     * On Render: the API's private `host:port` (Blueprint `fromService` hostport),
     * used when `API_INTERNAL_URL` is not set (spec 0007).
     */
    API_INTERNAL_HOSTPORT: z
      .string()
      .regex(/^[a-z0-9.-]+:\d{2,5}$/)
      .optional(),
  }),
);
const apiInternalUrl =
  parsed.API_INTERNAL_URL ??
  (parsed.API_INTERNAL_HOSTPORT ? `http://${parsed.API_INTERNAL_HOSTPORT}` : undefined);
// `next build` runs as production: a missing URL would bake localhost into the rewrite.
if (parsed.NODE_ENV === "production" && !apiInternalUrl) {
  throw new EnvError([{ name: "API_INTERNAL_URL", problem: "missing" }]);
}
if (parsed.DEPLOY_ENV !== "development" && parsed.NODE_ENV !== "production") {
  throw new EnvError([{ name: "NODE_ENV", problem: "must be production when deployed" }]);
}

/** Server-only env for the web app. Parsed when next.config loads, so a bad value stops the boot. */
export const webEnv = {
  API_INTERNAL_URL: apiInternalUrl ?? "http://localhost:4000",
  /** Which deployment this is; the showcase page is hidden in production (spec 0008). */
  deployEnv: parsed.DEPLOY_ENV,
  release: releaseOf(parsed),
};
