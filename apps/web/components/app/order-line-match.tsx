"use client";

import { useMemo } from "react";
import type { OrderDetail } from "@/lib/order-detail";
import { matchQuestion } from "@/lib/order-edit";
import type { EditState, OrderEdit } from "@/lib/order-edit-state";
import { OrderEditForm } from "./order-edit-form";
import { ProductPicker } from "./product-picker";

/**
 * Gives a typed line its product, in the line's place (spec 0019 AC-14): the search of the
 * client's catalog, then one question, because a match can't be undone here.
 */
export function OrderLineMatch({
  edit,
  state,
  order,
  line,
}: {
  edit: OrderEdit;
  state: EditState;
  order: OrderDetail;
  line: OrderDetail["lines"][number];
}) {
  const { product } = state;
  const taken = useMemo(() => new Set(order.lines.flatMap((l) => l.sku?.id ?? [])), [order.lines]);
  return (
    <OrderEditForm
      label="Match product"
      state={state}
      submit={product ? "Match product" : null}
      onSubmit={() => void edit.save(order.orderVersion)}
      {...(product ? { onBack: () => edit.change({ product: null }) } : {})}
      onCancel={edit.cancel}
    >
      {product ? (
        <div className="grid gap-1">
          <p className="font-medium wrap-anywhere">{matchQuestion(line.title, product)}</p>
          <p className="text-muted-foreground">This can&apos;t be undone here.</p>
        </div>
      ) : (
        <>
          <p className="wrap-anywhere">
            <span className="font-medium">{line.title}</span>{" "}
            <span className="whitespace-nowrap tabular-nums">× {line.quantity}</span>
          </p>
          <div className="rounded-control border border-input">
            <ProductPicker
              clientId={order.client.id}
              taken={taken}
              offersTaken
              noResult="Not in the catalog yet? Add the product under Inventory first."
              initialText={state.search}
              onText={(search) => edit.change({ search })}
              onPick={({ id, sku, name, imageUrl }) =>
                edit.change({ product: { id, sku, name, imageUrl } })
              }
            />
          </div>
        </>
      )}
    </OrderEditForm>
  );
}
