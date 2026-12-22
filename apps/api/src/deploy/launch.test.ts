import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEPLOY_ONLY_VARS } from "./runtime-env";

const run = promisify(execFile);

// Spec 0007, AC-5: runs the real launcher beside a stand in for the API, which reports
// what an attacker inside the API could read.
describe.skipIf(process.platform !== "linux")("launch", () => {
  let dir: string;
  const deployOnly = Object.fromEntries(DEPLOY_ONLY_VARS.map((n) => [n, "deploy-only-value"]));
  const owner = "postgresql://pns_owner:OWNER-PW@dpg-x:5432/pns";
  const launch = (env: Record<string, string>) =>
    run(
      process.execPath,
      ["--import", "tsx", "--max-old-space-size=99", path.join(dir, "deploy/launch.ts")],
      { env: { PATH: process.env.PATH, ...deployOnly, ...env } },
    );

  beforeAll(async () => {
    // Inside node_modules, so the copies resolve this app's packages.
    dir = await mkdtemp(path.resolve(__dirname, "../../node_modules/.launch-test-"));
    await mkdir(path.join(dir, "deploy"));
    for (const file of ["launch.ts", "runtime-env.ts"]) {
      await cp(path.join(__dirname, file), path.join(dir, "deploy", file));
    }
    await writeFile(
      path.join(dir, "main.js"),
      `const raw = require("node:fs").readFileSync("/proc/self/environ", "utf8");
       console.log(JSON.stringify({ proc: raw.split("\\0"), env: process.env, args: process.execArgv }));`,
    );
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("starts the API with no deploy only value, not even in /proc/self/environ", async () => {
    const { stdout } = await launch({ DATABASE_MIGRATOR_URL: owner });
    const seen = JSON.parse(stdout) as {
      proc: string[];
      env: Record<string, string>;
      args: string[];
    };
    // It looks in the right place: the derived login is there.
    expect(seen.proc.join("\n")).toMatch(/^DATABASE_URL=postgresql:\/\/pns_app:/m);
    for (const name of DEPLOY_ONLY_VARS) {
      expect(seen.env).not.toHaveProperty(name);
      expect(seen.proc.filter((line) => line.startsWith(`${name}=`))).toEqual([]);
    }
    expect(stdout).not.toContain("OWNER-PW");
    expect(seen.args).toContain("--max-old-space-size=99"); // start.sh's heap cap
  });

  it("a malformed owner URL stops the start without printing its password", async () => {
    const failed = await launch({
      DATABASE_MIGRATOR_URL: "postgresql://o:OWNER-PW@bad host/pns",
    }).then(
      () => undefined,
      (error: { code: number; stdout: string; stderr: string }) => error,
    );
    expect(failed?.code).toBe(1);
    expect(failed?.stderr).toContain("the database owner's URL is not a valid URL");
    expect(failed!.stdout + failed!.stderr).not.toContain("OWNER-PW");
  });
});
