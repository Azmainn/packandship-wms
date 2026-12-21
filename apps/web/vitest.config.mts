import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // Same `@/` alias as tsconfig.json (shadcn's generated imports use it).
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  // e2e/ holds Playwright tests, run by `pnpm e2e`, not by Vitest.
  test: { exclude: [...configDefaults.exclude, "e2e/**"] },
});
