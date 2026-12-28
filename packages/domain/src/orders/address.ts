/** What can be wrong with a ship to address (spec 0013 AC-5). Codes name fields, never values. */
export const ADDRESS_PROBLEMS = [
  "name_missing",
  "address1_missing",
  "city_missing",
  "region_missing",
  "region_invalid",
  "postal_code_missing",
  "postal_code_invalid",
  // No longer returned: an address in another country is held by the area gate (spec 0022).
  "country_not_us",
  // Never returned by checkAddress: migration 0009 writes it on orders older than the check.
  "not_checked",
] as const;
export type AddressProblem = (typeof ADDRESS_PROBLEMS)[number];

/** How each problem reads, at a form's field and in a list (spec 0016). The only such map. */
export const ADDRESS_PROBLEM_LABELS: Record<AddressProblem, string> = {
  name_missing: "Name or company is missing",
  address1_missing: "Street address is missing",
  city_missing: "City is missing",
  region_missing: "State is missing",
  region_invalid: "State is not a US state code",
  postal_code_missing: "ZIP code is missing",
  postal_code_invalid: "ZIP code is not valid",
  country_not_us: "Country is not the United States",
  not_checked: "Address was never checked",
};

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
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
  DC: "District of Columbia",
  AS: "American Samoa",
  GU: "Guam",
  MP: "Northern Mariana Islands",
  PR: "Puerto Rico",
  VI: "Virgin Islands",
  FM: "Federated States of Micronesia",
  MH: "Marshall Islands",
  PW: "Palau",
  AA: "Armed Forces Americas",
  AE: "Armed Forces Europe",
  AP: "Armed Forces Pacific",
};
const REGION_CODES = new Map(
  Object.entries(REGIONS).map(([code, name]) => [name.toUpperCase(), code]),
);
/** The choices of a State field: every code a ship to address may hold, with its name. */
export const SHIP_TO_REGIONS: readonly { code: string; name: string }[] = Object.entries(
  REGIONS,
).map(([code, name]) => ({ code, name }));

/** Sent as the country by some sources; for us a state of the US (spec 0022 AC-3). */
const US_TERRITORIES = new Set(["PR", "GU", "VI", "AS", "MP"]);
const US_NAMES = new Set(["USA", "UNITED STATES", "UNITED STATES OF AMERICA"]);

/**
 * Marks that show nothing and come along when an address is pasted: soft hyphen, zero width
 * space, word joiners, the byte order mark, and the marks that set the writing direction.
 */
const UNSEEN = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** The two joiners shape letters inside a name (Persian, Hindi), so only the ends lose them. */
const ENDS = /^[\s\u200c\u200d]+|[\s\u200c\u200d]+$/g;

/**
 * Fillers and marks that also show nothing, but belong to how some names are written. So a
 * field of nothing else is empty, and beside real text they stay.
 */
const NOTHING = /^(?:\s|\u034f|\u180e|\u200c|\u200d|\u2800|\u3164|\ufe0f)*$/;

function clean(value: string | null | undefined): string | null {
  const text = value?.replace(UNSEEN, "").replace(ENDS, "") ?? "";
  return NOTHING.test(text) ? null : text;
}

/** The address as it is stored. Changes how it is written, never what it says. */
export function normalizeShipTo(raw: RawShipTo): NormalizedShipTo {
  const region = clean(raw.region)?.toUpperCase() ?? null;
  const country = clean(raw.country)?.toUpperCase() ?? null;
  const territory = country !== null && US_TERRITORIES.has(country) ? country : null;
  const postalCode = clean(raw.postalCode);
  return {
    name: clean(raw.name),
    company: clean(raw.company),
    address1: clean(raw.address1),
    address2: clean(raw.address2),
    city: clean(raw.city),
    region: territory ?? (region && (REGION_CODES.get(region) ?? region)),
    postalCode:
      postalCode && postalCode.replace(/^(\d{5})[ \u00a0\u2011\u2013-]?(\d{4})$/, "$1-$2"),
    country: territory || (country && US_NAMES.has(country)) ? "US" : country,
    email: clean(raw.email),
    phone: clean(raw.phone),
  };
}

/**
 * What stops this address from shipping, by format only. Phone and email are never required.
 * `areaCountry` is the country of the order's warehouse. An address in another country has no
 * problem here: its formats are unknown, and the area gate holds its order (spec 0022 AC-3).
 */
export function checkAddress(shipTo: NormalizedShipTo, areaCountry: string): AddressProblem[] {
  if (shipTo.country !== null && shipTo.country !== areaCountry) return [];
  const problems: AddressProblem[] = [];
  if (!shipTo.name && !shipTo.company) problems.push("name_missing");
  if (!shipTo.address1) problems.push("address1_missing");
  if (!shipTo.city) problems.push("city_missing");
  if (!shipTo.region) problems.push("region_missing");
  else if (!Object.hasOwn(REGIONS, shipTo.region)) problems.push("region_invalid");
  if (!shipTo.postalCode) problems.push("postal_code_missing");
  else if (!/^\d{5}(-\d{4})?$/.test(shipTo.postalCode)) problems.push("postal_code_invalid");
  return problems;
}
