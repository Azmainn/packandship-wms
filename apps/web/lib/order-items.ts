import { orderLinesInputSchema } from "@pns/shared/orders";
import type { OrderDetail } from "./order-detail";
import {
  type OrderErrors,
  orderErrorsAt,
  type OrderLine,
  type OrderProduct,
  productLine,
} from "./orders";

/** What the items form of the drawer holds and sends (spec 0028 AC-9). Pure. */

/** A line of the form. `lineId` is the order's own line; null for a product added just now. */
export interface ItemLine extends OrderLine {
  lineId: string | null;
}
type Stored = Pick<OrderDetail, "lines">;

const itemOf = ({ id, title, quantity, sku }: OrderDetail["lines"][number]): ItemLine => ({
  id,
  lineId: id,
  product: sku,
  title,
  quantity: String(quantity),
});

/** The form's first lines: the order's own. */
export const itemsOf = (order: Stored): ItemLine[] => order.lines.map(itemOf);

/**
 * The lines with a picked product. One that was taken off in this form comes back as the line
 * it was, for on the server it never left.
 */
export function withProduct(
  items: readonly ItemLine[],
  product: OrderProduct,
  order: Stored,
): ItemLine[] {
  const was = order.lines.find(({ sku }) => sku?.id === product.id);
  return [...items, was ? itemOf(was) : { ...productLine(product), lineId: null }];
}

/** A typed quantity: digits only, else NaN, which the rule refuses. */
const typedQuantity = (text: string): number => (/^\d+$/.test(text.trim()) ? Number(text) : NaN);

/** The full list as it is sent, or what is wrong with it: the API's own rules, before the call. */
export function readItems(items: readonly ItemLine[], expectedVersion: number) {
  const parsed = orderLinesInputSchema.safeParse({
    expectedVersion,
    lines: items.map(({ lineId, product, quantity }) => ({
      ...(lineId === null ? { skuId: product?.id } : { id: lineId }),
      quantity: typedQuantity(quantity),
    })),
  });
  if (parsed.success) return { ok: true as const, body: parsed.data };
  const errors: OrderErrors = orderErrorsAt(parsed.error.issues.map((i) => i.path.join(".")));
  return { ok: false as const, errors };
}
