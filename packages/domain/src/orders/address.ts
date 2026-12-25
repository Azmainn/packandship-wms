/** What can be wrong with a ship to address (spec 0013 AC-5). Codes name fields, never values. */
export const ADDRESS_PROBLEMS = [
  "name_missing",
  "address1_missing",
  "city_missing",
  "region_missing",
  "region_invalid",
  "postal_code_missing",
  "postal_code_invalid",
  "country_not_us",
  // Never returned by checkAddress: migration 0009 writes it on orders older than the check.
  "not_checked",
] as const;
export type AddressProblem = (typeof ADDRESS_PROBLEMS)[number];

/** A ship to address as a source sends it. */
export interface RawShipTo {
  name?: string | null | undefined;
  company?: string | null | undefined;
  address1?: string | null | undefined;
  address2?: string | null | undefined;
  city?: string | null | undefined;
  region?: string | null | undefined;
  postalCode?: string | null | undefined;
  country?: string | null | undefined;
  email?: string | null | undefined;
  phone?: string | null | undefined;
}

/** Trimmed, with `null` for every field that holds nothing. */
export type NormalizedShipTo = { [K in keyof Required<RawShipTo>]: string | null };

/** The 62 USPS codes: 50 states, DC, the territories and freely associated states, military. */
const REGIONS: Record<string, string> = {
  AL: "ALABAMA",
  AK: "ALASKA",
  AZ: "ARIZONA",
  AR: "ARKANSAS",
  CA: "CALIFORNIA",
  CO: "COLORADO",
  CT: "CONNECTICUT",
  DE: "DELAWARE",
  FL: "FLORIDA",
  GA: "GEORGIA",
  HI: "HAWAII",
  ID: "IDAHO",
  IL: "ILLINOIS",
  IN: "INDIANA",
  IA: "IOWA",
  KS: "KANSAS",
  KY: "KENTUCKY",
  LA: "LOUISIANA",
  ME: "MAINE",
  MD: "MARYLAND",
  MA: "MASSACHUSETTS",
  MI: "MICHIGAN",
  MN: "MINNESOTA",
  MS: "MISSISSIPPI",
  MO: "MISSOURI",
  MT: "MONTANA",
  NE: "NEBRASKA",
  NV: "NEVADA",
  NH: "NEW HAMPSHIRE",
  NJ: "NEW JERSEY",
  NM: "NEW MEXICO",
  NY: "NEW YORK",
  NC: "NORTH CAROLINA",
  ND: "NORTH DAKOTA",
  OH: "OHIO",
  OK: "OKLAHOMA",
  OR: "OREGON",
  PA: "PENNSYLVANIA",
  RI: "RHODE ISLAND",
  SC: "SOUTH CAROLINA",
  SD: "SOUTH DAKOTA",
  TN: "TENNESSEE",
  TX: "TEXAS",
  UT: "UTAH",
  VT: "VERMONT",
  VA: "VIRGINIA",
  WA: "WASHINGTON",
  WV: "WEST VIRGINIA",
  WI: "WISCONSIN",
  WY: "WYOMING",
  DC: "DISTRICT OF COLUMBIA",
  AS: "AMERICAN SAMOA",
  GU: "GUAM",
  MP: "NORTHERN MARIANA ISLANDS",
  PR: "PUERTO RICO",
  VI: "VIRGIN ISLANDS",
  FM: "FEDERATED STATES OF MICRONESIA",
  MH: "MARSHALL ISLANDS",
  PW: "PALAU",
  AA: "ARMED FORCES AMERICAS",
  AE: "ARMED FORCES EUROPE",
  AP: "ARMED FORCES PACIFIC",
};
const REGION_CODES = new Map(Object.entries(REGIONS).map(([code, name]) => [name, code]));

const US_NAMES = new Set(["USA", "UNITED STATES", "UNITED STATES OF AMERICA"]);

const clean = (value: string | null | undefined): string | null => value?.trim() || null;

/** The address as it is stored. Changes how it is written, never what it says. */
export function normalizeShipTo(raw: RawShipTo): NormalizedShipTo {
  const region = clean(raw.region)?.toUpperCase() ?? null;
  const country = clean(raw.country)?.toUpperCase() ?? null;
  const postalCode = clean(raw.postalCode);
  return {
    name: clean(raw.name),
    company: clean(raw.company),
    address1: clean(raw.address1),
    address2: clean(raw.address2),
    city: clean(raw.city),
    region: region && (REGION_CODES.get(region) ?? region),
    postalCode: postalCode && postalCode.replace(/^(\d{5})(\d{4})$/, "$1-$2"),
    country: country && (US_NAMES.has(country) ? "US" : country),
    email: clean(raw.email),
    phone: clean(raw.phone),
  };
}

/** What stops this address from shipping, by format only. Phone and email are never required. */
export function checkAddress(shipTo: NormalizedShipTo): AddressProblem[] {
  const problems: AddressProblem[] = [];
  if (!shipTo.name && !shipTo.company) problems.push("name_missing");
  if (!shipTo.address1) problems.push("address1_missing");
  if (!shipTo.city) problems.push("city_missing");
  if (!shipTo.region) problems.push("region_missing");
  else if (!Object.hasOwn(REGIONS, shipTo.region)) problems.push("region_invalid");
  if (!shipTo.postalCode) problems.push("postal_code_missing");
  else if (!/^\d{5}(-\d{4})?$/.test(shipTo.postalCode)) problems.push("postal_code_invalid");
  if (shipTo.country !== "US") problems.push("country_not_us");
  return problems;
}
