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
    shipToNameBidx: [
      ...new Set(
        nameTokens(shipTo.name ?? "")
          .map((t) => dp.blindIndex(orgId, "ship_to_name", t))
          .filter((h): h is string => h !== null),
      ),
    ],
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
