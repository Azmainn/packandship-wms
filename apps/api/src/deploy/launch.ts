import { replaceProcessEnv, runtimeDatabaseEnv } from "./runtime-env";

// The container's start command (spec 0007, AC-5). Derive the app, relay and auth logins,
// drop the migrator login, then load the API. Nothing else may be imported first:
// `main` reads the env when its modules load.
replaceProcessEnv(runtimeDatabaseEnv(process.env));
// eslint-disable-next-line @typescript-eslint/no-require-imports -- must load after the env swap
require("../main");
