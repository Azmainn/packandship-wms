import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const E2E_WEB_PORT = 3100;
export const E2E_API_PORT = 4100;
export const STATE_FILE = join(tmpdir(), "pns-e2e-state.json");

export interface StackState {
  dbName: string;
  baseUrl: string;
  apiLog: string;
  firstAdminLink: string;
  firstAdminEmail: string;
  pids: number[];
}

export const readState = (): StackState =>
  JSON.parse(readFileSync(STATE_FILE, "utf8")) as StackState;

/** The newest emailed link for `to`, from the API's log mail lines (MAIL_TRANSPORT=log). */
export function lastMailLink(to: string): string {
  // eslint-disable-next-line no-control-regex -- strip the logger's colour codes
  const plain = readFileSync(readState().apiLog, "utf8").replace(/\u001b\[[0-9;]*m/g, "");
  const hit = plain
    .split("\n")
    .reverse()
    .find((l) => l.includes("[mail:log]") && l.includes(`to=${to} `));
  const link = hit?.match(/link=(\S+)/)?.[1];
  if (!link) throw new Error(`no mail link for ${to}`);
  return link;
}
