import { replaceProcessEnv, runtimeDatabaseEnv } from "./runtime-env";

// Side effect module for owner tools run in a Render shell (spec 0007): derive the
// app's DATABASE_URL (and the relay and auth URLs) from the migrator URL and role
// passwords, keeping the migrator.
// Import it before anything that loads AppModule, which reads the env on import.
replaceProcessEnv(runtimeDatabaseEnv(process.env, { keepDeployVars: true }));
