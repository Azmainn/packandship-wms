import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { ruleProblems } from "./render-yaml-rules.mjs";

const blueprint = (...envVars) => ({ services: [{ type: "web", envVars }] });

test("both Blueprints pass", () => {
  for (const file of ["render.yaml", "render.free.yaml"]) {
    const doc = parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
    assert.deepEqual(ruleProblems(doc, file), []);
  }
});

test("a literal value is refused unless the variable is a known plain setting", () => {
  for (const key of [
    "DATA_ENCRYPTION_KEYS",
    "BACKUP_S3_ACCESS_KEY_ID",
    "SESSION_SIGNING_KEYS",
    "BACKUP_PRIVATE_KEY_PEM",
    "CARRIER_CREDENTIALS",
    "BETTER_AUTH_SECRET",
    "SOMETHING_NEW",
  ]) {
    const [problem, ...rest] = ruleProblems(blueprint({ key, value: "HIDE-ME" }), "render.yaml");
    assert.match(problem, new RegExp(`${key} has a literal value`));
    assert.doesNotMatch(problem, /HIDE-ME/);
    assert.deepEqual(rest, []);
  }
  assert.equal(ruleProblems(blueprint({ key: "X_KEYS", previewValue: "x" }), "").length, 1);
});

test("plain settings and values Render fills in are allowed", () => {
  const doc = blueprint(
    { key: "PORT", value: "10000" },
    { key: "BETTER_AUTH_SECRET", generateValue: true },
    { key: "SENTRY_DSN", sync: false },
    { key: "DATABASE_MIGRATOR_URL", fromDatabase: { name: "db", property: "connectionString" } },
  );
  assert.deepEqual(ruleProblems(doc, "render.yaml"), []);
});

test("a URL with a password is refused anywhere", () => {
  const doc = { services: [{ preDeployCommand: "run postgresql://owner:pw@db/pns" }] };
  assert.equal(ruleProblems(doc, "render.yaml").length, 1);
});

test("a start command that could skip the launcher is refused", () => {
  const doc = { services: [{ name: "api", dockerCommand: "node dist/main.js" }] };
  assert.equal(ruleProblems(doc, "render.yaml").length, 1);
});

test("free staging can't quietly start to cost money", () => {
  const url = new URL("../render.free.yaml", import.meta.url);
  const doc = parse(readFileSync(url, "utf8"));
  doc.services[0].plan = "starter";
  assert.deepEqual(ruleProblems(doc, "render.free.yaml"), [
    "free staging: both plans must be free",
  ]);
});
