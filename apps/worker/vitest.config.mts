import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tests make and migrate whole databases: quick alone, over Vitest's 5 seconds when
  // every package tests at once. The same limits as apps/api.
  test: { testTimeout: 20_000, hookTimeout: 30_000 },
});
