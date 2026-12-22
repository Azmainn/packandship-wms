// Validates render.yaml against Render's published Blueprint schema and our own rules
// (spec 0007, AC-1).
// Usage: node scripts/check-render-yaml.mjs render.yaml
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { ruleProblems } from "./render-yaml-rules.mjs";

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

const problems = ruleProblems(doc, basename(file));
if (!validate(doc)) {
  for (const e of validate.errors ?? []) problems.push(`${e.instancePath || "/"} ${e.message}`);
}
if (problems.length > 0) {
  console.error(`${file} is not valid:\n` + problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
console.error(`${file}: matches Render's Blueprint schema`);
