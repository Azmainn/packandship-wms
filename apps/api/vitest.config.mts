import { randomBytes } from "node:crypto";
import { defineConfig } from "vitest/config";

/** Made for each run: no key is committed, not even a test one (spec 0016 AC-2). */
const key = () => randomBytes(32).toString("base64");

export default defineConfig({
  test: {
    // ConfigModule validates env when AppModule is imported, before any hook runs.
    env: {
      WEB_ORIGIN: "http://localhost:3000",
      LOG_LEVEL: "error",
      BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-0123456789",
      DATA_ENCRYPTION_KEYS: `test:${key()}`,
      DATA_INDEX_KEY: key(),
      MAIL_TRANSPORT: "memory",
      NODE_ENV: "test",
      // Each test file starts an API with its own pool and an in-process worker pool;
      // with the default of 10 each, parallel files ran Postgres out of connections in CI.
      DATABASE_POOL_MAX: "4",
    },
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
