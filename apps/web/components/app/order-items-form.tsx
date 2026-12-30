"use client";

import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tag } from "@/components/ui/tag";
import type { OrderDetail } from "@/lib/order-detail";
import type { EditState, OrderEdit } from "@/lib/order-edit-state";
import { type ItemLine, withProduct } from "@/lib/order-items";
import { lineName, NOT_IN_CATALOG } from "@/lib/orders";
import { OrderEditForm } from "./order-edit-form";
import { ProductPhoto } from "./product-photo";
import { ProductPicker } from "./product-picker";

/** One line: how many of it, and the button that takes it off. */
function ItemRow({
  line,
  name,
  error,
  onQuantity,
  onRemove,
}: {
  line: ItemLine;
  name: string;
  error: string | undefined;
  onQuantity: (quantity: string) => void;
  onRemove: () => void;
}) {
  const field = useId();
  const { product, title, quantity } = line;
  return (
    <li className="grid gap-1">
      <div className="flex items-end gap-3">
        <ProductPhoto src={product?.imageUrl ?? null} alt="" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium wrap-anywhere">{title}</span>
          {product ? (
            <span className="block text-xs wrap-anywhere text-muted-foreground">{product.sku}</span>
          ) : (
            <Tag>{NOT_IN_CATALOG}</Tag>
          )}
        </span>
        <span className="grid w-20 shrink-0 gap-1">
          <Label htmlFor={field}>Quantity</Label>
          <Input
            id={field}
            aria-label={`Quantity of ${name}`}
            inputMode="numeric"
            autoComplete="off"
            maxLength={7}
            value={quantity}
            {...(error ? { "aria-invalid": true, "aria-describedby": `${field}-error` } : {})}
            onChange={(e) => onQuantity(e.target.value)}
          />
        </span>
        <Button variant="ghost" size="icon" aria-label={`Remove ${name}`} onClick={onRemove}>
          <XIcon aria-hidden />
        </Button>
      </div>
      {error ? (
        <p id={`${field}-error`} className="text-xs text-destructive-text">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * Changes the items of an order entered by hand or from a file, in their place (spec 0028
 * AC-9): how many of each, one more product, or one less. Nothing changes before it is saved.
 */
export function OrderItemsForm({
  edit,
  state,
  order,
}: {
  edit: OrderEdit;
  state: EditState;
  order: OrderDetail;
}) {
  const { items, errors } = state;
  const [open, setOpen] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const taken = useMemo(() => new Set(items.flatMap((l) => l.product?.id ?? [])), [items]);
  return (
    <OrderEditForm
      label="Items"
      state={state}
      submit="Save items"
      onSubmit={() => void edit.save(order.orderVersion)}
      onCancel={edit.cancel}
    >
      {items.length > 0 ? (
        <ul aria-label="Products on this order" className="grid gap-3">
          {items.map((line, i) => (
            <ItemRow
              key={line.id}
              line={line}
              name={lineName(items, i)}
              error={errors[`lines.${i}.quantity`]}
              onQuantity={(quantity) =>
                edit.change(
                  { items: items.map((l, j) => (j === i ? { ...l, quantity } : l)) },
                  `lines.${i}.quantity`,
                )
              }
              onRemove={() => {
                edit.change({ items: items.filter((_, j) => j !== i) }, "lines");
                // The button is gone; keep the keyboard close by.
                add.current?.focus();
              }}
            />
          ))}
        </ul>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={add}
            className="justify-self-start"
            {...(errors.lines ? { "aria-describedby": errorId } : {})}
          >
            <PlusIcon aria-hidden />
            Add product
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0">
          <ProductPicker
            clientId={order.client.id}
            taken={taken}
            onPick={({ id, sku, name, imageUrl }) => {
              const product = { id, sku, name, imageUrl };
              edit.change({ items: withProduct(items, product, order) }, "lines");
              setOpen(false);
            }}
          />
        </PopoverContent>
      </Popover>
      {errors.lines ? (
        <p id={errorId} className="text-xs text-destructive-text">
          {errors.lines}
        </p>
      ) : null}
      {order.shippingOnly ? null : (
        <p className="text-muted-foreground">
          Stock is checked again after you save. The order can&apos;t ship until it has its stock.
        </p>
      )}
    </OrderEditForm>
  );
}
