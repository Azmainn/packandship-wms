"use client";

import { SHIP_TO_REGIONS } from "@pns/domain/browser";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { type OrderErrors, SHIP_TO_MAX, type ShipToField } from "@/lib/orders";
import { Combobox } from "./combobox";

const STATES = SHIP_TO_REGIONS.map(({ code, name }) => ({
  value: code,
  label: `${name} (${code})`,
}));

/** The nine fields of a ship to address: of the New order form and of the drawer's address form. */
export function AddressFields({
  values,
  errors,
  onChange,
}: {
  values: Record<ShipToField, string>;
  /** By the API's own path (`shipTo.city`). */
  errors: OrderErrors;
  onChange: (field: ShipToField, value: string) => void;
}) {
  const text = (field: ShipToField) => ({
    name: field,
    // The person's own address book is not the customer's address.
    autoComplete: "off",
    maxLength: SHIP_TO_MAX,
    value: values[field],
    onChange: (e: { target: { value: string } }) => onChange(field, e.target.value),
  });
  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Name" error={errors["shipTo.name"]}>
          {(control) => <Input {...control} {...text("name")} />}
        </Field>
        <Field label="Company" error={errors["shipTo.company"]}>
          {(control) => <Input {...control} {...text("company")} />}
        </Field>
      </div>
      <Field label="Address line 1" error={errors["shipTo.address1"]}>
        {(control) => <Input {...control} {...text("address1")} />}
      </Field>
      <Field label="Address line 2" error={errors["shipTo.address2"]}>
        {(control) => <Input {...control} {...text("address2")} />}
      </Field>
      <Field label="City" error={errors["shipTo.city"]}>
        {(control) => <Input {...control} {...text("city")} />}
      </Field>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="State" error={errors["shipTo.region"]}>
          {(control) => (
            <Combobox
              {...control}
              options={STATES}
              value={values.region || null}
              onChange={(code) => onChange("region", code ?? "")}
              placeholder="Choose a state"
              searchLabel="Search states"
            />
          )}
        </Field>
        <Field label="ZIP" error={errors["shipTo.postalCode"]}>
          {(control) => <Input {...control} {...text("postalCode")} inputMode="numeric" />}
        </Field>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Phone" error={errors["shipTo.phone"]}>
          {(control) => <Input {...control} {...text("phone")} type="tel" />}
        </Field>
        <Field label="Email" error={errors["shipTo.email"]}>
          {(control) => <Input {...control} {...text("email")} type="email" />}
        </Field>
      </div>
    </>
  );
}
