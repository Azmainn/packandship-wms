import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Sku } from "@/lib/skus";
import { ProductDetailBody } from "./product-drawer";
import { ProductsTable } from "./products-table";

const product: Sku = {
  id: "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f",
  client: { id: "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d", code: "ACME", name: "Acme Tees" },
  sku: "TEE-1",
  name: "Black tee",
  imageUrl: "https://img.example/tee.png",
  barcodes: ["111", "222", "333"],
  weightOz: 20.5,
  lengthIn: 10,
  widthIn: 8.5,
  heightIn: 3,
  handlingFlags: ["fragile", "hazmat"],
  reorderLevel: 12,
  safetyStock: 3,
  status: "active",
  createdAt: "2026-12-25T10:00:00.000Z",
  updatedAt: "2026-12-25T10:00:00.000Z",
};
const bare: Sku = {
  ...product,
  id: "31111111-2222-4333-8444-555555555555",
  sku: "MUG-1",
  name: "Mug",
  imageUrl: null,
  barcodes: [],
  weightOz: null,
  lengthIn: null,
  widthIn: null,
  heightIn: null,
  handlingFlags: [],
  reorderLevel: null,
  safetyStock: 0,
};

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("ProductsTable (spec 0014 AC-12, AC-13)", () => {
  const render = (oneClient: boolean) =>
    renderToStaticMarkup(
      <ProductsTable
        oneClient={oneClient}
        rows={[product, bare]}
        state="ready"
        drawer={{ href: (id) => `/inventory?sku=${id}`, open: () => undefined }}
        empty={{ title: "No products yet" }}
      />,
    );
  const headers = (html: string) =>
    [...html.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => text(m[1]!).trim());

  it("has the five columns, and no Client column for one client", () => {
    expect(headers(render(false))).toEqual(["Product", "SKU", "Client", "Barcode", "Weight"]);
    expect(headers(render(true))).toEqual(["Product", "SKU", "Barcode", "Weight"]);
  });

  it("shows the first barcode and how many more, and says what is not set", () => {
    const t = text(render(false));
    expect(t).toMatch(/Black tee TEE-1 TEE-1 Acme Tees 111 \+ ?2 1 lb 4\.5 oz/);
    expect(t).toContain("Mug MUG-1 MUG-1 Acme Tees Not set Not set");
  });

  it("puts the code under the name for a phone only", () => {
    expect(render(false)).toMatch(/<span class="[^"]*\btruncate\b[^"]*\bmd:hidden\b[^"]*">TEE-1</);
  });

  it("shows the photo when there is one and the neutral tile when there is none", () => {
    const html = render(false);
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain('src="https://img.example/tee.png"');
    expect(html).toMatch(/<span data-slot="product-photo"/);
  });
});

describe("ProductDetailBody (AC-12, AC-14)", () => {
  it("shows every field, flags by their label", () => {
    const html = renderToStaticMarkup(<ProductDetailBody product={product} />);
    const t = text(html);
    for (const s of [
      "SKU TEE-1",
      "Client Acme Tees",
      "Weight 1 lb 4.5 oz",
      "Dimensions 10 × 8.5 × 3 in",
      "Barcodes 111 222 333",
      "Handling Fragile Hazmat (ground only)",
      "Reorder level 12",
      "Safety stock 3",
      "Created",
    ]) {
      expect(t).toContain(s);
    }
    expect(t).not.toContain("Archived");
    // The name is the drawer's title, and shows there only.
    expect(t).not.toContain("Black tee");
    expect(html).toContain("<img ");
    expect(html).not.toMatch(/<(input|button|form)\b/);
  });

  it("says Not set for each empty value, and marks an archived product", () => {
    const html = renderToStaticMarkup(
      <ProductDetailBody product={{ ...bare, status: "archived" }} />,
    );
    const t = text(html);
    for (const label of ["Weight", "Dimensions", "Barcodes", "Handling", "Reorder level"]) {
      expect(t).toContain(`${label} Not set`);
    }
    expect(t).toContain("Safety stock 0");
    expect(t).toContain("Archived");
    expect(html).not.toContain("<img ");
  });
});
