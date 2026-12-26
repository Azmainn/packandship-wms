import { TabLinks } from "@/components/app/tab-links";

/** Inventory's pill tabs (spec 0017 AC-21). Every role that holds `stock.read` has both. */
export function InventoryTabs({ active }: { active: "products" | "stock" }) {
  return (
    <TabLinks
      label="Inventory sections"
      items={[
        { href: "/inventory", label: "Products", active: active === "products" },
        { href: "/inventory/stock", label: "Stock", active: active === "stock" },
      ]}
    />
  );
}
