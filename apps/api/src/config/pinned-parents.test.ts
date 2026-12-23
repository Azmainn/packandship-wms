import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

// We use these two directly, and a package we use brings its own copy. Two copies of
// different versions could disagree (better-call signs the cookie Better Auth reads).
const PAIRS = [
  ["better-call", "better-auth"],
  ["express", "@nestjs/platform-express"],
] as const;

type Manifest = { name?: string; dependencies?: Record<string, string> };

const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Manifest;

/** The package.json of an installed package, found upwards from its entry file. */
function manifestOf(name: string): Manifest {
  let dir = path.dirname(createRequire(__filename).resolve(name));
  while (dir !== path.dirname(dir)) {
    try {
      const found = read(path.join(dir, "package.json"));
      if (found.name === name) return found;
    } catch {
      // no package.json in this folder
    }
    dir = path.dirname(dir);
  }
  throw new Error(`no package.json for ${name}`);
}

describe("versions that must match the package that brings them", () => {
  const ours = read(path.join(__dirname, "..", "..", "package.json"));

  it.each(PAIRS)("%s is the version %s uses", (child, parent) => {
    const wanted = manifestOf(parent).dependencies?.[child];
    expect(wanted).toBeDefined();
    expect(ours.dependencies?.[child]).toBe(wanted);
  });
});
