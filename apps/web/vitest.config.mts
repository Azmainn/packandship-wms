import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // e2e/ holds Playwright tests, run by `pnpm e2e`, not by Vitest.
  test: { exclude: [...configDefaults.exclude, "e2e/**"] },
});
