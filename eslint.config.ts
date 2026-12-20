import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import prettier from "eslint-config-prettier";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores([
    "**/node_modules/",
    "**/dist/",
    "**/.next/",
    "**/.turbo/",
    "**/coverage/",
    "**/next-env.d.ts",
    ".agents/",
    ".claude/",
  ]),
  js.configs.recommended,
  // Type-aware rules: they catch un-awaited promises and unsafe `any` on money and stock paths.
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      eqeqeq: ["error", "always"],
      "no-console": ["error", { allow: ["error"] }],
    },
  },
  {
    // Config files and scripts are not part of any tsconfig project.
    files: ["*.config.ts", "**/*.config.ts", "**/*.config.mts", "**/*.mjs", "**/*.mts", "**/*.cjs"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // Nest injects through constructor parameters; `import type` would erase the class
    // reference that `@Inject(SomeClass)` and module metadata need.
    files: ["apps/api/**/*.ts"],
    rules: { "@typescript-eslint/consistent-type-imports": "off" },
  },
  {
    // The standalone worker logs JSON lines to stdout until pino arrives (feature 8).
    files: ["apps/worker/src/main.ts"],
    rules: { "no-console": "off" },
  },
  {
    // packages/domain is pure (ARCHITECTURE.md §4): relative imports and zod only.
    files: ["packages/domain/src/**/*.ts"],
    ignores: ["packages/domain/src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?!\\.{1,2}/|zod$|zod/).+",
              message:
                "packages/domain is pure: only relative imports and zod (no node:*, @pns/db, apps or integrations).",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { "react-hooks": reactHooks, "@next/next": nextPlugin },
    settings: { next: { rootDir: "apps/web" } },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
    },
  },
  {
    files: ["**/*.test.ts"],
    rules: {
      // Tests poke at results and mocks; keep the unsafe-any rules for app code.
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
    },
  },
  prettier,
);
