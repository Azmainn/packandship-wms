/** Ship to fields as the API sends them (decrypted). */
export interface ShipToView {
  name: string | null;
  company?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country: string;
  email?: string | null;
  phone?: string | null;
}

const blank = (v: string | null | undefined) => (v ?? "").trim() === "";

/** "Jane Doe" to "J. D***"; a single word "Cher" to "C***". */
function maskName(name: string | null): string | null {
  if (blank(name)) return null;
  const words = name!.trim().split(/\s+/);
  const initial = (w: string) => w[0]!.toUpperCase();
  if (words.length === 1) return `${initial(words[0]!)}***`;
  return `${initial(words[0]!)}. ${initial(words.at(-1)!)}***`;
}

/**
 * Customer details for a role that sees them masked (finance, spec 0005 AC-6): name
 * reduced to initials, street, company, email and phone removed, postal code cut to
 * its first 3 characters. City, region and country stay.
 */
export function maskShipTo(shipTo: ShipToView): ShipToView {
  const postal = blank(shipTo.postalCode) ? null : shipTo.postalCode!.trim();
  return {
    name: maskName(shipTo.name),
    company: null,
    address1: null,
    address2: null,
    city: blank(shipTo.city) ? null : shipTo.city!,
    region: blank(shipTo.region) ? null : shipTo.region!,
    postalCode: postal === null ? null : postal.length > 3 ? `${postal.slice(0, 3)}**` : postal,
    country: shipTo.country,
    email: null,
    phone: null,
  };
}
