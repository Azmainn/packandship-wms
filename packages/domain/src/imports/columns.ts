/**
 * The columns of an order file (spec 0025 AC-2): what we can read from one, and which of the
 * file's columns holds it. The labels are also the header of the template file.
 */
export const IMPORT_FIELDS = [
  "reference",
  "name",
  "company",
  "address1",
  "address2",
  "city",
  "region",
  "postalCode",
  "country",
  "email",
  "phone",
  "sku",
  "quantity",
  "title",
  "placedDate",
  "service",
  "tags",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Without a column for each of these the import can't start. */
export const REQUIRED_IMPORT_FIELDS = [
  "reference",
  "sku",
  "quantity",
] as const satisfies readonly ImportField[];

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  reference: "Order reference",
  name: "Name",
  company: "Company",
  address1: "Address 1",
  address2: "Address 2",
  city: "City",
  region: "State",
  postalCode: "ZIP",
  country: "Country",
  email: "Email",
  phone: "Phone",
  sku: "SKU code",
  quantity: "Quantity",
  title: "Item title",
  placedDate: "Placed date",
  service: "Service",
  tags: "Tags",
};

/** Which column of the file holds each field, counted from 0. A field left out has none. */
export type ImportMapping = { [K in ImportField]?: number | undefined };

/** The fields the import can't start without that have no column yet. */
export const missingImportFields = (mapping: ImportMapping): ImportField[] =>
  REQUIRED_IMPORT_FIELDS.filter((field) => mapping[field] === undefined);

/** Header names each field is known by, best first, as `plain` writes them. */
const NAMES: Record<ImportField, readonly string[]> = {
  reference: [
    "order reference",
    "order ref",
    "order number",
    "order no",
    "order id",
    "order",
    "reference",
    "reference number",
    "ref",
    "po number",
  ],
  name: ["name", "full name", "recipient", "recipient name", "customer name", "customer"],
  company: ["company", "company name", "business name"],
  address1: ["address 1", "address line 1", "address", "street", "street address", "street 1"],
  address2: ["address 2", "address line 2", "street 2", "apartment", "apt", "suite", "unit"],
  city: ["city", "town"],
  region: ["state", "state code", "region", "province", "state province"],
  postalCode: ["zip", "zip code", "zipcode", "postal code", "postalcode", "postcode"],
  country: ["country", "country code"],
  email: ["email", "email address", "e mail", "customer email"],
  phone: ["phone", "phone number", "telephone", "mobile", "customer phone"],
  sku: ["sku code", "sku", "item sku", "product sku", "variant sku", "item code", "product code"],
  quantity: ["quantity", "qty", "item quantity", "item qty", "units"],
  title: [
    "item title",
    "title",
    "item name",
    "product name",
    "product title",
    "item",
    "product",
    "item description",
    "description",
  ],
  placedDate: ["placed date", "order date", "date placed", "placed at", "created at", "date"],
  service: ["service", "shipping service", "shipping method", "ship method", "delivery service"],
  tags: ["tags", "tag", "order tags"],
};
/** Fields a file may write as `Ship to name` or `Shipping city`. */
const SHIP_TO: ReadonlySet<ImportField> = new Set([
  "name",
  "company",
  "address1",
  "address2",
  "city",
  "region",
  "postalCode",
  "country",
  "email",
  "phone",
]);
const SHIP_TO_PREFIX = /^(?:ship to|shipping|delivery|recipient) (?=.)/;

/** `Ship-To_Address1` as `ship to address 1`. */
const plain = (header: string) =>
  header
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .trim();

/**
 * The column of each field, from the names in the header. A column serves one field, and a
 * field whose name is not known stays without one: the person picks it.
 */
export function guessImportMapping(header: readonly string[]): ImportMapping {
  const names = header.map(plain);
  const taken = new Set<number>();
  const mapping: ImportMapping = {};
  for (const field of IMPORT_FIELDS) {
    const find = (read: (name: string) => string) => {
      for (const known of NAMES[field]) {
        const column = names.findIndex((name, i) => !taken.has(i) && read(name) === known);
        if (column >= 0) return column;
      }
      return undefined;
    };
    // `Shipping name` before `Name`: beside it, a bare name is often the buyer's.
    const column =
      (SHIP_TO.has(field)
        ? find((name) => (SHIP_TO_PREFIX.test(name) ? name.replace(SHIP_TO_PREFIX, "") : ""))
        : undefined) ?? find((name) => name);
    if (column === undefined) continue;
    mapping[field] = column;
    taken.add(column);
  }
  return mapping;
}

/**
 * Whether the first row of a file names its columns: it has a name, and none that is only a
 * number, a phone or a ZIP, as every row of data has (its quantity). Such a row would lose an order and store a
 * customer's details as column names.
 */
export const isImportHeader = (cells: readonly string[]): boolean =>
  cells.some((cell) => cell.trim() !== "") &&
  !cells.some((cell) => /^(?=.*\d)[\d\s().,+/-]+$/.test(cell) || cell.includes("@"));
