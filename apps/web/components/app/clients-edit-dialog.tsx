"use client";

import { CLIENT_NAME_MAX, RETURN_ADDRESS_MAX, US_REGIONS } from "@pns/domain/browser";
import { type FormEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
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
  addressLines,
  changedAddress,
  type AddressField,
  type ClientDetail,
  type ClientEditDraft,
  type ClientEditErrors,
  clientEditErrors,
  type ClientEditField,
  type ClientEditKey,
  editDraftOf,
  EMPTY_ADDRESS,
  isUnsure,
  readClientEdit,
  saveFailure,
} from "@/lib/clients";
import { useClientWrites } from "@/lib/clients-query";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";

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

/** An address as on a label, or that there is none. */
export function AddressText({ address }: { address: ClientDetail["returnAddress"] }) {
  if (!address) return <span className="text-muted-foreground">Not set</span>;
  return addressLines(address).map((line, i) => (
    <span key={i} className="block">
      {line}
    </span>
  ));
}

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
  // The client as it was when the form opened. A read that lands while the form is open
  // changes `client`, and must not change what counts as the person's edit.
  // Only an address someone else saved, shown to the person, moves it.
  const [opened, setOpened] = useState(client);
  // Set by a refusal: the address as it is now, for the person to compare with.
  const [addressNow, setAddressNow] = useState<ClientDetail["returnAddress"]>();
  const addressNote = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<ClientEditDraft>(() => editDraftOf(opened));
  const [errors, setErrors] = useState<ClientEditErrors>({});
  const form = useRef<HTMLFormElement>(null);
  const firstAddressField = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const mounted = useMounted();
  const writes = useClientWrites(client.id);
  useOpenForm();
  // What a save without a clear answer sent, in this form or an earlier one: the server may
  // hold it. A later read does not clear it here, for `opened` stays what it was.
  const [unsure, setUnsure] = useState<ReadonlySet<ClientEditKey>>(writes.unsureFields);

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
    // Drawn at once, with the fields usable again, so the first one with an error can take
    // focus: the form scrolls, and focus brings that field into view.
    flushSync(() => {
      setBusy(false);
      setErrors(next);
    });
    form.current?.querySelector<HTMLElement>(":not(form)[aria-invalid=true]")?.focus();
  }

  /** Someone else changed the address. Saving again now replaces what is shown here. */
  function showChangedAddress(now: ClientDetail["returnAddress"]) {
    flushSync(() => {
      setBusy(false);
      setOpened((before) => ({ ...before, returnAddress: now }));
      setAddressNow(now);
    });
    addressNote.current?.focus();
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const read = readClientEdit(opened, draft, unsure);
    if (!read.ok) {
      refuse(read.errors);
      return;
    }
    if (Object.keys(read.body).length === 0) {
      onDone();
      return;
    }
    // The fields are inert from here, so the keyboard waits on the button.
    saveButton.current?.focus();
    setBusy(true);
    setErrors({});
    setAddressNow(undefined);
    try {
      await writes.edit(read.body);
    } catch (error) {
      if (!mounted.current) {
        // The form is gone (Back, a link): say it where the person is now.
        toast.error(saveFailure(error));
        return;
      }
      if (isUnsure(error)) {
        const sent = writes.unsureFields();
        setUnsure((before) => new Set([...before, ...sent]));
      }
      const now = changedAddress(error);
      if (now === undefined) refuse(clientEditErrors(error));
      else showChangedAddress(now);
      return;
    }
    toast.success("Client saved");
    if (!mounted.current) return;
    setBusy(false);
    onDone();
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
      <div inert={busy} className="grid min-h-0 flex-1 gap-6 overflow-y-auto px-6 pb-6">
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
          hint="Skips stock reservation. It can change only while the client has no open orders and no stock on hand."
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
          {addressNow === undefined ? null : (
            <div
              ref={addressNote}
              role="alert"
              tabIndex={-1}
              className="grid gap-1 rounded-control border border-destructive-text p-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <p className="font-medium">
                Nothing was saved. This address changed after you opened the form. It is now:
              </p>
              <div>
                <AddressText address={addressNow} />
              </div>
              <p className="text-muted-foreground">Saving again replaces it with yours below.</p>
            </div>
          )}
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
          <Button ref={saveButton} variant="primary" type="submit" loading={busy}>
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
