import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // ConfigModule validates env when AppModule is imported, before any hook runs.
    env: {
      WEB_ORIGIN: "http://localhost:3000",
      LOG_LEVEL: "error",
      BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-0123456789",
      MAIL_TRANSPORT: "memory",
      NODE_ENV: "test",
    },
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
