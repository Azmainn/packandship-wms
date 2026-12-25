"use client";

import { CLIENT_NAME_MAX, RETURN_ADDRESS_MAX, US_REGIONS } from "@pns/domain/browser";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  addressIsEmpty,
  type AddressField,
  type ClientDetail,
  type ClientEditDraft,
  type ClientEditErrors,
  clientEditErrors,
  type ClientEditField,
  editDraftOf,
  EMPTY_ADDRESS,
  readClientEdit,
} from "@/lib/clients";
import { useClientWrites } from "@/lib/clients-query";

const LABELS: Record<AddressField, string> = {
  name: "Contact or business name",
  company: "Company (optional)",
  address1: "Address line 1",
  address2: "Address line 2 (optional)",
  city: "City",
  region: "Region",
  postalCode: "ZIP code",
  phone: "Phone (optional)",
};

function EditForm({
  client,
  busy,
  setBusy,
  onDone,
}: {
  client: ClientDetail;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState<ClientEditDraft>(() => editDraftOf(client));
  const [errors, setErrors] = useState<ClientEditErrors>({});
  const form = useRef<HTMLFormElement>(null);
  const firstAddressField = useRef<HTMLInputElement>(null);
  const writes = useClientWrites(client.id);

  /** Takes a change, and drops the errors of what changed (the form's on any change). */
  function change(next: Partial<ClientEditDraft>, ...fields: readonly ClientEditField[]) {
    setDraft((before) => ({ ...before, ...next }));
    setErrors((before) => {
      const kept = { ...before };
      delete kept.form;
      for (const field of fields) delete kept[field];
      return kept;
    });
  }
  const changeAddress = (field: AddressField, value: string) =>
    change({ address: { ...draft.address, [field]: value } }, `returnAddress.${field}`);

  function refuse(next: ClientEditErrors) {
    setErrors(next);
    // The form scrolls: bring the first field with an error into view.
    requestAnimationFrame(() => {
      form.current?.querySelector<HTMLElement>(":not(form)[aria-invalid=true]")?.focus();
    });
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const read = readClientEdit(client, draft);
    if (!read.ok) {
      refuse(read.errors);
      return;
    }
    if (Object.keys(read.body).length === 0) {
      onDone();
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      await writes.edit(read.body);
      toast.success("Client saved");
      onDone();
    } catch (error) {
      refuse(clientEditErrors(error));
    } finally {
      setBusy(false);
    }
  }

  const addressText = (field: Exclude<AddressField, "region">) => (
    <Field label={LABELS[field]} error={errors[`returnAddress.${field}`]}>
      {(control) => (
        <Input
          {...control}
          ref={field === "name" ? firstAddressField : undefined}
          name={`returnAddress.${field}`}
          type={field === "phone" ? "tel" : "text"}
          autoComplete="off"
          maxLength={RETURN_ADDRESS_MAX[field]}
          value={draft.address[field]}
          onChange={(e) => changeAddress(field, e.target.value)}
        />
      )}
    </Field>
  );

  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={(e) => void onSubmit(e)}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="grid min-h-0 flex-1 gap-6 overflow-y-auto px-6 pb-6">
        <Field label="Name" error={errors.name}>
          {(control) => (
            <Input
              {...control}
              name="name"
              autoComplete="off"
              maxLength={CLIENT_NAME_MAX}
              value={draft.name}
              onChange={(e) => change({ name: e.target.value }, "name")}
            />
          )}
        </Field>
        <Field
          label="Shipping only"
          hint="Skips stock reservation. It can change only while the client has no open orders."
          error={errors.shippingOnly}
        >
          {(control) => (
            <Switch
              {...control}
              checked={draft.shippingOnly}
              onCheckedChange={(shippingOnly) => change({ shippingOnly }, "shippingOnly")}
            />
          )}
        </Field>
        <section aria-labelledby="client-return-address-h" className="grid gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="grid gap-1">
              <h3 id="client-return-address-h" className="text-md font-semibold">
                Return address
              </h3>
              <p className="text-xs text-muted-foreground">
                If empty, returns come back to the warehouse.
              </p>
            </div>
            {addressIsEmpty(draft.address) ? null : (
              <Button
                size="sm"
                onClick={() => {
                  setDraft((before) => ({ ...before, address: EMPTY_ADDRESS }));
                  setErrors(({ name, shippingOnly }) => ({
                    ...(name ? { name } : {}),
                    ...(shippingOnly ? { shippingOnly } : {}),
                  }));
                  // The button is gone; keep the keyboard at the fields it emptied.
                  firstAddressField.current?.focus();
                }}
              >
                Clear address
              </Button>
            )}
          </div>
          {addressText("name")}
          {addressText("company")}
          {addressText("address1")}
          {addressText("address2")}
          {addressText("city")}
          <div className="grid grid-cols-2 gap-4">
            <Field label={LABELS.region} error={errors["returnAddress.region"]}>
              {(control) => (
                <Select
                  value={draft.address.region}
                  onValueChange={(region) => changeAddress("region", region)}
                >
                  <SelectTrigger {...control}>
                    <SelectValue placeholder="Choose" />
                  </SelectTrigger>
                  <SelectContent>
                    {US_REGIONS.map((code) => (
                      <SelectItem key={code} value={code}>
                        {code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            {addressText("postalCode")}
          </div>
          {addressText("phone")}
        </section>
      </div>
      <div className="grid gap-3 border-t border-border px-6 py-4">
        <FormError>{errors.form}</FormError>
        <DialogFooter>
          <DialogClose asChild>
            <Button disabled={busy}>Cancel</Button>
          </DialogClose>
          <Button variant="primary" type="submit" loading={busy}>
            Save client
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

/**
 * "Edit client" (spec 0015 AC-15): name, shipping mode and return address. It sends only
 * what differs, after the API's own checks. While a save is on its way the dialog stays
 * open: it may still land, so closing must not seem to stop it.
 */
export function EditClientDialog({
  client,
  open,
  onOpenChange,
}: {
  client: ClientDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-11/12 max-w-lg flex-col p-0">
        <DialogHeader className="px-6 pt-6">
          <DialogTitle>Edit client</DialogTitle>
          <DialogDescription>The code and the warehouse stay as they are.</DialogDescription>
        </DialogHeader>
        <EditForm
          client={client}
          busy={busy}
          setBusy={setBusy}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
