import type { DataProtection } from "./protection";
import { nameTokens, normalizePhone, normalizePostalCode, normalizeText } from "./protection";

/** A customer's ship to address in plain form; only ever in memory. */
export interface ShipTo {
  name?: string | null;
  company?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  email?: string | null;
  phone?: string | null;
  /** ISO 3166 alpha-2, stored plain. Defaults to US. */
  country?: string;
}

/** The `orders` columns for a ship to address: ciphertext, blind indexes, plain country. */
export interface ShipToColumns {
  shipToNameEnc: string | null;
  shipToCompanyEnc: string | null;
  shipToAddress1Enc: string | null;
  shipToAddress2Enc: string | null;
  shipToCityEnc: string | null;
  shipToRegionEnc: string | null;
  shipToPostalCodeEnc: string | null;
  shipToEmailEnc: string | null;
  shipToPhoneEnc: string | null;
  shipToCountry: string;
  shipToNameBidx: string[];
  shipToEmailBidx: string | null;
  shipToPhoneBidx: string | null;
  shipToPostalCodeBidx: string | null;
  shipToCityBidx: string | null;
}

const FIELDS = [
  ["name", "shipToNameEnc"],
  ["company", "shipToCompanyEnc"],
  ["address1", "shipToAddress1Enc"],
  ["address2", "shipToAddress2Enc"],
  ["city", "shipToCityEnc"],
  ["region", "shipToRegionEnc"],
  ["postalCode", "shipToPostalCodeEnc"],
  ["email", "shipToEmailEnc"],
  ["phone", "shipToPhoneEnc"],
] as const;

/** Whose address it is. */
export interface ShipToOwner {
  orgId: string;
  orderId: string;
}

/**
 * Associated data for one field: a ciphertext copied to another org, order or column
 * does not decrypt.
 */
const shipToContext = ({ orgId, orderId }: ShipToOwner, field: string) =>
  `${orgId}:orders:${orderId}:ship_to.${field}`;

/** The search key of every different word, for a name, a company or a search text. */
const nameWordKeys = (dp: DataProtection, orgId: string, words: string) =>
  nameTokens(words)
    .map((word) => dp.blindIndex(orgId, "ship_to_name", word))
    .filter((key): key is string => key !== null);

/**
 * The only way order code writes ship to fields: every `_enc` value and its `_bidx`
 * hashes come from the same input, so search never drifts from what is stored.
 */
export function encryptShipTo(
  dp: DataProtection,
  owner: ShipToOwner,
  shipTo: ShipTo,
): ShipToColumns {
  const { orgId } = owner;
  const country = (shipTo.country ?? "US").toUpperCase();
  const enc = (field: string, value: string | null | undefined) =>
    value === null || value === undefined || value === ""
      ? null
      : dp.encryptField(value, shipToContext(owner, field));
  const columns = Object.fromEntries(
    FIELDS.map(([field, column]) => [column, enc(field, shipTo[field])]),
  ) as Pick<ShipToColumns, (typeof FIELDS)[number][1]>;
  return {
    ...columns,
    shipToCountry: country,
    // The company's words sit with the name's, so a word of either finds the order (spec 0020).
    shipToNameBidx: nameWordKeys(dp, orgId, `${shipTo.name ?? ""} ${shipTo.company ?? ""}`),
    shipToEmailBidx: dp.blindIndex(orgId, "ship_to_email", normalizeText(shipTo.email ?? "")),
    shipToPhoneBidx: dp.blindIndex(orgId, "ship_to_phone", normalizePhone(shipTo.phone ?? "")),
    shipToPostalCodeBidx: dp.blindIndex(
      orgId,
      "ship_to_postal_code",
      normalizePostalCode(shipTo.postalCode ?? "", country),
    ),
    shipToCityBidx: dp.blindIndex(orgId, "ship_to_city", normalizeText(shipTo.city ?? "")),
  };
}

export function decryptShipTo(
  dp: DataProtection,
  owner: ShipToOwner,
  row: Pick<ShipToColumns, (typeof FIELDS)[number][1] | "shipToCountry">,
): Required<ShipTo> {
  const out: Record<string, string | null> = {};
  for (const [field, column] of FIELDS) {
    const stored = row[column];
    out[field] = stored === null ? null : dp.decryptField(stored, shipToContext(owner, field));
  }
  return { ...(out as Omit<Required<ShipTo>, "country">), country: row.shipToCountry };
}

/** Search keys for a staff search term, hashed the same way as stored values. */
export const shipToSearch = {
  nameWord: (dp: DataProtection, orgId: string, word: string) =>
    dp.blindIndex(orgId, "ship_to_name", nameTokens(word)[0] ?? ""),
  email: (dp: DataProtection, orgId: string, email: string) =>
    dp.blindIndex(orgId, "ship_to_email", normalizeText(email)),
  phone: (dp: DataProtection, orgId: string, phone: string) =>
    dp.blindIndex(orgId, "ship_to_phone", normalizePhone(phone)),
  postalCode: (dp: DataProtection, orgId: string, postalCode: string, country = "US") =>
    dp.blindIndex(orgId, "ship_to_postal_code", normalizePostalCode(postalCode, country)),
  city: (dp: DataProtection, orgId: string, city: string) =>
    dp.blindIndex(orgId, "ship_to_city", normalizeText(city)),
};

/** The keys of one search text; null or an empty list for a kind whose shape it does not fit. */
export interface CustomerSearchKeys {
  email: string | null;
  phone: string | null;
  postalCode: string | null;
  city: string | null;
  /** Every one of them must be in `ship_to_name_bidx`. */
  nameWords: string[];
}

/** The most words a search text is read as a name with (spec 0020). */
const NAME_WORDS_MAX = 8;

/**
 * What one search text looks for in the customer details (spec 0020, "What a search text
 * matches"): an order is found when any kind matches. Whole words and whole values only.
 */
export function customerSearchKeys(
  dp: DataProtection,
  orgId: string,
  text: string,
): CustomerSearchKeys {
  const t = text.trim();
  const digits = t.replace(/\D/g, "").length;
  const isWords = /\p{L}/u.test(t) && !t.includes("@");
  const nameWords = isWords ? nameWordKeys(dp, orgId, t) : [];
  return {
    email: t.includes("@") && !/\s/.test(t) ? shipToSearch.email(dp, orgId, t) : null,
    phone:
      /^[\d\s+().-]+$/.test(t) && digits >= 7 && digits <= 15
        ? shipToSearch.phone(dp, orgId, t)
        : null,
    postalCode: /^\d{5}(?:[-\s]?\d{4})?$/.test(t) ? shipToSearch.postalCode(dp, orgId, t) : null,
    city: isWords ? shipToSearch.city(dp, orgId, t) : null,
    nameWords: nameWords.length <= NAME_WORDS_MAX ? nameWords : [],
  };
}
