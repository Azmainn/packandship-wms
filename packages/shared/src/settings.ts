import { z } from "zod";

/**
 * Organization settings (`org_settings` rows). Each key has a Zod schema and a default;
 * a missing row means the default applies. Adding a key never needs a migration.
 */
export const orgSettingsSchema = {
  /** CLAUDE.md rule 15: stays false until wallet and unknown-outcome recovery are tested. */
  live_bulk_labels_enabled: z.boolean(),
} as const;

export type OrgSettingKey = keyof typeof orgSettingsSchema;
export type OrgSettingValue<K extends OrgSettingKey> = z.infer<(typeof orgSettingsSchema)[K]>;

export const orgSettingDefaults: { [K in OrgSettingKey]: OrgSettingValue<K> } = {
  live_bulk_labels_enabled: false,
};

/** Parse a stored setting value, falling back to the default when the row is missing. */
export function readOrgSetting<K extends OrgSettingKey>(
  key: K,
  stored: unknown,
): OrgSettingValue<K> {
  if (stored === undefined || stored === null) return orgSettingDefaults[key];
  return orgSettingsSchema[key].parse(stored);
}
