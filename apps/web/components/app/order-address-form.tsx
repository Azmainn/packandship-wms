"use client";

import type { EditState, OrderEdit } from "@/lib/order-edit-state";
import { AddressFields } from "./address-fields";
import { OrderEditForm } from "./order-edit-form";

/** Edits an order's address, in the address's place (specs 0019 AC-13 and 0028 AC-9). */
export function OrderAddressForm({
  edit,
  state,
  orderVersion,
}: {
  edit: OrderEdit;
  state: EditState;
  /** Of the order on screen, as the button is pressed. */
  orderVersion: number;
}) {
  return (
    <OrderEditForm
      label="Ship to address"
      state={state}
      submit="Save address"
      onSubmit={() => void edit.save(orderVersion)}
      onCancel={edit.cancel}
    >
      <AddressFields
        values={state.shipTo}
        errors={state.errors}
        onChange={(field, value) =>
          edit.change({ shipTo: { ...state.shipTo, [field]: value } }, `shipTo.${field}`)
        }
      />
    </OrderEditForm>
  );
}
