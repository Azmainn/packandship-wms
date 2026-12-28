/**
 * The area rule (spec 0022 AC-2), the same for every order source: an order ships only inside
 * the country of its warehouse. Both are two letter codes as they are stored; a US territory
 * was read as the United States before (`normalizeShipTo`).
 */
export const isInsideArea = (shipToCountry: string, warehouseCountry: string): boolean =>
  shipToCountry === warehouseCountry;
