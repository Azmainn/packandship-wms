// Our own rules for the Render Blueprints, on top of Render's schema (spec 0007).

/** The only variables that may have their value written in the file. None is a secret. */
const PLAIN_SETTINGS = new Set([
  "NODE_ENV",
  "DEPLOY_ENV",
  "LOG_LEVEL",
  "PORT",
  "TRUST_PROXY",
  "WORKER_IN_PROCESS",
  "DATABASE_POOL_MAX",
  "MAIL_TRANSPORT",
]);
/** A URL that carries a password, anywhere in the file. */
const URL_WITH_PASSWORD = /:\/\/[^/\s]*:[^/\s]*@/;

/** Values in the file that are, or could be, secrets: refused unless known to be plain. */
function literalValues(node, path = "$") {
  if (typeof node === "string") {
    return URL_WITH_PASSWORD.test(node) ? [`${path} is a URL with a password in it`] : [];
  }
  if (!node || typeof node !== "object") return [];
  const problems = Object.entries(node).flatMap(([k, v]) => literalValues(v, `${path}.${k}`));
  if ("key" in node && ("value" in node || "previewValue" in node)) {
    if (!PLAIN_SETTINGS.has(node.key)) {
      problems.push(
        `${path}: ${node.key} has a literal value; use generateValue or sync: false, or add it to the plain settings if it can never be a secret`,
      );
    }
  }
  return problems;
}

/** Free staging must stay free, private and updated by hand (spec 0007 AC-13). */
function freeStaging(doc) {
  const problems = [];
  const [db, ...otherDbs] = doc.databases ?? [];
  const [web, ...otherServices] = doc.services ?? [];
  const expect = (ok, what) => ok || problems.push(`free staging: ${what}`);
  expect(db && !otherDbs.length && web && !otherServices.length, "one database, one service");
  expect(db?.plan === "free" && web?.plan === "free", "both plans must be free");
  expect(db?.ipAllowList?.length === 0, "the database must allow no public address");
  expect(db?.postgresMajorVersion === "16", "Postgres 16");
  expect(web?.type === "web" && web?.healthCheckPath === "/healthz", "a web service on /healthz");
  expect(web?.autoDeployTrigger === "off", "autoDeployTrigger must be off");
  // The image CI builds and tests must be the one Render builds.
  expect(web?.runtime === "docker", "runtime must be docker");
  expect(web?.dockerfilePath === "./deploy/free/Dockerfile", "the tested Dockerfile");
  expect(web?.dockerContext === ".", "the repository root as the build context");
  expect(!web?.preDeployCommand, "the free plan has no pre deploy command");
  return problems;
}

/** The image's own command drops the owner login (AC-5); another one could skip that. */
function startCommands(doc) {
  return (doc.services ?? [])
    .filter((s) => s.dockerCommand)
    .map((s) => `${s.name}: no dockerCommand, the image starts itself`);
}

/** Every broken rule of a parsed Blueprint, as text. */
export function ruleProblems(doc, fileName) {
  return [
    ...literalValues(doc),
    ...startCommands(doc),
    ...(fileName === "render.free.yaml" ? freeStaging(doc) : []),
  ];
}
