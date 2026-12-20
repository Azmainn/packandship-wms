import { describe, expect, it } from "vitest";
import { orgSettingDefaults, orgSettingsSchema, readOrgSetting } from "./settings";

describe("org settings", () => {
  it("defaults every key, and each default passes its own schema", () => {
    for (const key of Object.keys(orgSettingsSchema) as (keyof typeof orgSettingsSchema)[]) {
      expect(orgSettingsSchema[key].safeParse(orgSettingDefaults[key]).success).toBe(true);
    }
  });

  it("keeps live bulk labels off by default (rule 15)", () => {
    expect(readOrgSetting("live_bulk_labels_enabled", undefined)).toBe(false);
  });

  it("rejects a stored value of the wrong type", () => {
    expect(() => readOrgSetting("live_bulk_labels_enabled", "yes")).toThrow();
  });
});
