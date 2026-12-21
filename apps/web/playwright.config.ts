import { defineConfig } from "@playwright/test";
import { E2E_WEB_PORT } from "./e2e/stack";

/**
 * Browser tests of the main sign in flows (spec 0004). `pnpm e2e` at the repo root
 * builds first, with `API_INTERNAL_URL` pointing at the e2e API (Next bakes rewrites
 * in at build time); global setup then starts the API and the web app on their own
 * ports against a throwaway database, so a dev stack on 3000/4000 is left alone.
 */
export default defineConfig({
  testDir: "./e2e",
  // The auth story runs first and creates the users the later projects sign in as.
  projects: [
    { name: "auth", testMatch: "auth.spec.ts" },
    {
      // Every other spec file lands here by default, after the auth story.
      name: "app",
      testMatch: "*.spec.ts",
      testIgnore: "auth.spec.ts",
      dependencies: ["auth"],
    },
  ],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL: `http://localhost:${E2E_WEB_PORT}`,
    trace: "off",
    ...(process.env.PW_CHROMIUM_PATH
      ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } }
      : {}),
  },
});
