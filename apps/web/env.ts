import { parseEnv } from "@pns/shared";
import { z } from "zod";

/** Server-only env for the web app. Parsed when next.config loads, so a bad value stops the boot. */
export const webEnv = parseEnv(
  z.object({
    /** Private URL of the API; the browser never sees it. */
    API_INTERNAL_URL: z.url().default("http://localhost:4000"),
  }),
);
