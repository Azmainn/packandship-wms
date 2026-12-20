import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // ConfigModule validates env when AppModule is imported, before any hook runs.
    env: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "warn" },
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
