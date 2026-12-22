import { afterEach, describe, expect, it, vi } from "vitest";

// Spec 0007: the web app's env, as Render and the Docker build give it.
const load = async (env: Record<string, string | undefined>) => {
  vi.resetModules();
  for (const k of [
    "NODE_ENV",
    "DEPLOY_ENV",
    "API_INTERNAL_URL",
    "API_INTERNAL_HOSTPORT",
    "RENDER_GIT_COMMIT",
    "RENDER",
  ]) {
    vi.stubEnv(k, env[k] as string);
  }
  return (await import("./env")).webEnv;
};

describe("webEnv", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("builds the API URL from Render's private host:port", async () => {
    const env = await load({
      NODE_ENV: "production",
      DEPLOY_ENV: "staging",
      API_INTERNAL_HOSTPORT: "pns-staging-api:10000",
      RENDER_GIT_COMMIT: "abcdef1234",
    });
    expect(env.API_INTERNAL_URL).toBe("http://pns-staging-api:10000");
    expect(env.release).toEqual({ deployEnv: "staging", commit: "abcdef1" });
  });

  it("an empty API_INTERNAL_URL (unset Docker build arg) falls back to the host:port", async () => {
    const env = await load({
      NODE_ENV: "production",
      DEPLOY_ENV: "staging",
      API_INTERNAL_URL: "",
      API_INTERNAL_HOSTPORT: "pns-staging-api:10000",
    });
    expect(env.API_INTERNAL_URL).toBe("http://pns-staging-api:10000");
  });

  it("a production build without either refuses, so localhost is never baked in", async () => {
    await expect(
      load({
        NODE_ENV: "production",
        DEPLOY_ENV: "staging",
        API_INTERNAL_URL: "",
        API_INTERNAL_HOSTPORT: "",
      }),
    ).rejects.toThrow(/API_INTERNAL_URL: missing/);
  });

  it("refuses a hostport that is not host:port", async () => {
    await expect(
      load({ NODE_ENV: "production", API_INTERNAL_HOSTPORT: "http://x:1/a" }),
    ).rejects.toThrow(/API_INTERNAL_HOSTPORT/);
  });

  it("a production build must say which DEPLOY_ENV it is for", async () => {
    const env = { NODE_ENV: "production", API_INTERNAL_URL: "http://localhost:4000" };
    await expect(load(env)).rejects.toThrow(/DEPLOY_ENV: missing/);
    await expect(load({ ...env, DEPLOY_ENV: "development", RENDER: "true" })).rejects.toThrow(
      /DEPLOY_ENV: must be staging or production/,
    );
    expect((await load({ ...env, DEPLOY_ENV: "development" })).deployEnv).toBe("development");
  });

  it("a deployed env must run as production", async () => {
    await expect(load({ NODE_ENV: "development", DEPLOY_ENV: "staging" })).rejects.toThrow(
      /NODE_ENV/,
    );
  });
});
