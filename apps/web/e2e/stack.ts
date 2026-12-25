import { spawn, type ChildProcess } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Moves every port and temporary file of a run, so two checkouts can test at the same
 * time: `E2E_PORT_OFFSET=10 pnpm e2e`. Steps of 10, because a run uses 3100 and 3101.
 * The root `e2e` script adds the same offset to the API address it builds into the web app.
 */
const offset = process.env.E2E_PORT_OFFSET || "0";
const PORT_OFFSET = Number(offset);
// Plain digits only: the shell in that script reads `010` as 8.
if (!/^(0|[1-9]\d?0)$/.test(offset) || PORT_OFFSET > 890) {
  throw new Error("E2E_PORT_OFFSET must be a multiple of 10 from 0 to 890");
}

export const E2E_WEB_PORT = 3100 + PORT_OFFSET;
export const E2E_API_PORT = 4100 + PORT_OFFSET;
/** A second web app, for the test where the API is down (`api-down.spec.ts`). */
export const API_DOWN_WEB_PORT = 3101 + PORT_OFFSET;
/** This run's own name for a file or folder in the system's temporary folder. */
export const tempPath = (name: string): string =>
  join(tmpdir(), `pns-e2e-${PORT_OFFSET ? `${PORT_OFFSET}-` : ""}${name}`);
export const STATE_FILE = tempPath("state.json");

export interface StackState {
  dbName: string;
  baseUrl: string;
  apiLog: string;
  firstAdminLink: string;
  pids: number[];
}

export const readState = (): StackState =>
  JSON.parse(readFileSync(STATE_FILE, "utf8")) as StackState;

export const root = resolve(__dirname, "../../..");

export interface Server {
  name: string;
  child: ChildProcess;
  log: string;
}

/** Starts one built app, with its output in a file. */
export function startServer(
  name: string,
  cwd: string,
  script: string,
  env: NodeJS.ProcessEnv,
): Server {
  const log = tempPath(`${name}-${Date.now()}.log`);
  const fd = openSync(log, "a");
  const child = spawn(process.execPath, [script], { cwd, env, stdio: ["ignore", fd, fd] });
  return { name, child, log };
}

/** The same server and files as the web image (global setup copies the static files in). */
export const WEB_DIR = join(root, "apps/web/.next/standalone/apps/web");
export const startWeb = (port: number, apiPort: number): Server =>
  startServer("web", WEB_DIR, "server.js", {
    ...process.env,
    NODE_ENV: "production",
    DEPLOY_ENV: "development",
    PORT: String(port),
    HOSTNAME: "0.0.0.0",
    API_INTERNAL_URL: `http://localhost:${apiPort}`,
  });

/** Waits until `server` answers on `url`; a server that stops first fails at once. */
export async function waitFor(url: string, server: Server, timeoutMs = 60_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const { exitCode, signalCode } = server.child;
    if (exitCode !== null || signalCode !== null)
      throw new Error(
        `The e2e ${server.name} server stopped (${signalCode ?? `exit code ${exitCode}`}) before it was ready. Its output: ${server.log}`,
      );
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} did not come up. The ${server.name} server's output: ${server.log}`);
}

/** The newest emailed link for `to`, from the API's log mail lines (MAIL_TRANSPORT=log). */
export function lastMailLink(to: string): string {
  // eslint-disable-next-line no-control-regex -- strip any colour codes
  const plain = readFileSync(readState().apiLog, "utf8").replace(/\u001b\[[0-9;]*m/g, "");
  // The API logs JSON lines (pino, spec 0007); the mail line is the `msg` field.
  const message = (line: string): string => {
    try {
      const parsed = JSON.parse(line) as { msg?: unknown };
      return typeof parsed.msg === "string" ? parsed.msg : "";
    } catch {
      return line;
    }
  };
  const hit = plain
    .split("\n")
    .map(message)
    .reverse()
    .find((l) => l.includes("[mail:log]") && l.includes(`to=${to} `));
  const link = hit?.match(/link=(\S+)/)?.[1];
  if (!link) throw new Error(`no mail link for ${to}`);
  return link;
}
