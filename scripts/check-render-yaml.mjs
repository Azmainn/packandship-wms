// Validates render.yaml against Render's published Blueprint schema (spec 0007, AC-1).
// Usage: node scripts/check-render-yaml.mjs render.yaml
import { readFileSync } from "node:fs";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";

const SCHEMA_URL = "https://render.com/schema/render.yaml.json";
const file = process.argv[2] ?? "render.yaml";

const res = await fetch(SCHEMA_URL);
if (!res.ok) {
  console.error(`could not fetch ${SCHEMA_URL}: HTTP ${res.status}`);
  process.exit(1);
}
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(await res.json());
const doc = parse(readFileSync(file, "utf8"));

// Our own rules on top of the schema: no literal secret values in the file.
const problems = [];
const SECRET_KEY = /SECRET|PASSWORD|TOKEN|_KEY$|DSN/;
/** A URL that carries a password, whatever its variable is called. */
const URL_WITH_PASSWORD = /:\/\/[^/\s]*:[^/\s]*@/;
const walk = (node, path) => {
  if (Array.isArray(node)) node.forEach((n, i) => walk(n, `${path}[${i}]`));
  else if (node && typeof node === "object") {
    if (typeof node.key === "string" && SECRET_KEY.test(node.key) && "value" in node) {
      problems.push(`${path}: ${node.key} has a literal value; use generateValue or sync: false`);
    }
    if (typeof node.value === "string" && URL_WITH_PASSWORD.test(node.value)) {
      problems.push(`${path}: ${node.key} is a URL with a password in it`);
    }
    for (const [k, v] of Object.entries(node)) walk(v, `${path}.${k}`);
  }
};
walk(doc, "$");

if (!validate(doc)) {
  for (const e of validate.errors ?? []) problems.push(`${e.instancePath || "/"} ${e.message}`);
}
if (problems.length > 0) {
  console.error(`${file} is not valid:\n` + problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
console.error(`${file}: matches Render's Blueprint schema`);
