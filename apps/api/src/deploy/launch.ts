import path from "node:path";
import { handOverEnv } from "./runtime-env";

// The container's start command (spec 0007, AC-5): derive the app, relay and auth logins,
// then become the API. Same process, new program and new environment, so the owner login is
// not even left in /proc, where deleting it from `process.env` would leave it readable.
const main = path.resolve(__dirname, "../main.js");
if (!process.execve)
  throw new Error("this Node.js has no process.execve; use the version in .nvmrc");
// If this fails, Node ends with an error; nothing after it runs.
process.execve(
  process.execPath,
  [process.execPath, ...process.execArgv, main],
  handOverEnv(process.env),
);
