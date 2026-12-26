"use client";

import {
  HANDLING_FLAG_LABELS,
  HANDLING_FLAGS,
  SKU_BARCODE_MAX,
  SKU_CODE_MAX,
  SKU_NAME_MAX,
} from "@pns/domain/browser";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tag } from "@/components/ui/tag";
import { api, endedAfterUnclear, messageOf } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";
import { useDrawerParam } from "@/lib/drawer-param";
import { useHydrated } from "@/lib/hydrated";
import { useOpenForm } from "@/lib/use-open-form";
import {
  draftOf,
  EMPTY_SKU_DRAFT,
  outcomeUnknown,
  readEdit,
  readNew,
  saveErrors,
  type Sku,
  SKU_PARAM,
  type SkuDraft,
  type SkuErrors,
  type SkuField,
  skuKeys,
  skuSchema,
  withPendingBarcode,
} from "@/lib/skus";
import { cn } from "@/lib/utils";
import { Combobox } from "./combobox";

/** The draft's text fields, and the field each one's error belongs to. */
const ERROR_FIELD = {
  sku: "sku",
  name: "name",
  pounds: "weightOz",
  ounces: "weightOz",
  lengthIn: "lengthIn",
  widthIn: "widthIn",
  heightIn: "heightIn",
  reorderLevel: "reorderLevel",
  safetyStock: "safetyStock",
} as const satisfies Partial<Record<keyof SkuDraft, SkuField>>;

const DIMENSIONS = [
  ["lengthIn", "Length (in)"],
  ["widthIn", "Width (in)"],
  ["heightIn", "Height (in)"],
] as const;
const DIMENSION_FIELDS: readonly SkuField[] = DIMENSIONS.map(([field]) => field);

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid gap-4">
      <h3 id={id} className="text-md font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The barcode field: type or scan, Enter adds one; each one in the list can be taken off. */
function Barcodes({
  draft,
  errors,
  onChange,
}: {
  draft: SkuDraft;
  errors: SkuErrors;
  onChange: (next: SkuDraft) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Field
      label="Barcodes"
      hint="Type or scan one, then press Enter to add it."
      error={errors.barcodes}
    >
      {(control) => (
        <>
          <Input
            {...control}
            ref={input}
            name="barcode"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="done"
            maxLength={SKU_BARCODE_MAX}
            value={draft.pendingBarcode}
            onChange={(e) => onChange({ ...draft, pendingBarcode: e.target.value })}
            onKeyDown={(e) => {
              // Also when empty: a scanner's extra Enter must not save the product.
              if (e.key !== "Enter") return;
              e.preventDefault();
              onChange(withPendingBarcode(draft));
            }}
          />
          {draft.barcodes.length > 0 ? (
            <ul aria-label="Added barcodes" className="flex flex-wrap gap-2">
              {draft.barcodes.map((barcode, i) => (
                <li key={barcode} className="max-w-full">
                  <Tag
                    className={cn(
                      "pr-0",
                      errors.barcodeIndex === i && "border-destructive-text text-destructive-text",
                    )}
                  >
                    <span className="truncate">{barcode}</span>
                    <button
                      type="button"
                      aria-label={`Remove barcode ${barcode}`}
                      className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      onClick={() => {
                        onChange({ ...draft, barcodes: draft.barcodes.filter((_, j) => j !== i) });
                        // The button is gone; keep the keyboard in the field.
                        input.current?.focus();
                      }}
                    >
                      <XIcon aria-hidden />
                    </button>
                  </Tag>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </Field>
  );
}

/**
 * The product form, for a new product and for an edit (spec 0014 AC-15, AC-16). It checks
 * the API's own rules before it sends; whether a code or a barcode is free is only known on
 * save. A save that gets no answer keeps the form and its values, and is never sent again
 * by itself.
 */
function ProductForm({
  product: current,
  busy,
  setBusy,
  onSaved,
}: {
  /** The product to edit; none for a new one. */
  product?: Sku;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  /**
   * With the saved product, or nothing when an edit changed nothing. Only while the form is
   * still there; the form shows the toast itself either way.
   */
  onSaved: (saved?: Sku) => void;
}) {
  // The product as it was when the form opened. A drawer opened again shows its last answer
  // while it asks for a new one, so `current` can change under an open form; compared with
  // that, a field nobody touched would look changed and send its old value.
  const [product] = useState(current);
  const [draft, setDraft] = useState<SkuDraft>(product ? draftOf(product) : EMPTY_SKU_DRAFT);
  const [errors, setErrors] = useState<SkuErrors>({});
  const hydrated = useHydrated();
  const form = useRef<HTMLFormElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const flagsId = useId();
  const queryClient = useQueryClient();
  useOpenForm();

  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
    enabled: !product,
  });
  const [picked] = useClientPick();
  // The pick as it was when the form opened: another tab may change it since.
  const [stored] = useState(picked);
  const clients = context.data?.clients ?? [];
  const only = clients.length === 1 ? clients[0]! : null;
  // Until the person chooses: the one client they have, or the sidebar's pick.
  const clientId = draft.clientId ?? only?.id ?? selectedClientId(clients, stored);

  /** Takes a change, and drops the errors of what changed (the form's on any change). */
  function change(next: SkuDraft, ...fields: readonly SkuField[]) {
    setDraft(next);
    setErrors((before) => {
      const kept = { ...before };
      delete kept.form;
      for (const field of fields) delete kept[field];
      if (fields.includes("barcodes")) delete kept.barcodeIndex;
      return kept;
    });
  }

  function text(field: keyof typeof ERROR_FIELD) {
    return {
      name: field,
      autoComplete: "off",
      value: draft[field],
      onChange: (e: { target: { value: string } }) => {
        const error = ERROR_FIELD[field];
        // One rule covers the three dimensions, so their errors go together.
        const all = DIMENSION_FIELDS.includes(error) ? DIMENSION_FIELDS : [error];
        change({ ...draft, [field]: e.target.value }, ...all);
      },
    };
  }

  // A save can outlive its form: Back closes the drawer or leaves the page.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** The fields of a save whose outcome is not known; the next save sends them again. */
  const unsure = useRef<ReadonlySet<string>>(new Set());

  function refuse(next: SkuErrors) {
    // Drawn at once, with the fields usable again, so the first one with an error can take
    // focus: the form scrolls, and focus brings that field into view.
    flushSync(() => {
      setBusy(false);
      setErrors(next);
    });
    form.current?.querySelector<HTMLElement>(":not(form)[aria-invalid=true]")?.focus();
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    // A barcode typed but not added yet is part of what the person sees, so it is saved.
    const complete = withPendingBarcode({ ...draft, clientId });
    setDraft(complete);
    const read = product ? readEdit(product, complete, unsure.current) : readNew(complete);
    if (!read.ok) {
      refuse(read.errors);
      return;
    }
    if (Object.keys(read.body).length === 0) {
      onSaved();
      return;
    }
    // The fields go inert while the save runs, so focus waits on the button.
    submit.current?.focus();
    setBusy(true);
    setErrors({});
    const refreshLists = () =>
      queryClient.invalidateQueries({ queryKey: skuKeys.lists, refetchType: "active" });
    let saved: Sku;
    try {
      saved = await api(product ? `/api/v1/skus/${product.id}` : "/api/v1/skus", {
        method: product ? "PATCH" : "POST",
        body: read.body,
        schema: skuSchema,
      });
    } catch (error) {
      const unknown = outcomeUnknown(error);
      if (unknown) {
        unsure.current = new Set([...unsure.current, ...Object.keys(read.body)]);
        void refreshLists();
        if (product) {
          void queryClient.invalidateQueries({ queryKey: skuKeys.detail(product.id) });
        }
      }
      if (mounted.current) {
        refuse(saveErrors(error, { barcodes: complete.barcodes, isNew: !product }));
      } else {
        toast.error(
          endedAfterUnclear(error)
            ? messageOf(error)
            : `${unknown ? "The product may not be saved." : "Product not saved."} ${messageOf(error)}`,
        );
      }
      return;
    }
    // A read of this product or the lists still on its way may hold the values from before
    // this save: its answer is dropped, or it would put them back on screen. Only these: the
    // person may have another product open by now, still loading.
    await Promise.all([
      queryClient.cancelQueries({ queryKey: skuKeys.lists }),
      queryClient.cancelQueries({ queryKey: skuKeys.detail(saved.id) }),
    ]);
    queryClient.setQueryData(skuKeys.detail(saved.id), saved);
    void refreshLists();
    toast.success(product ? "Product saved" : "Product created");
    if (!mounted.current) return;
    setBusy(false);
    onSaved(saved);
  }

  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={(e) => void onSubmit(e)}
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Inert while a save runs: what is typed then would not be part of it. */}
      <div inert={busy} className="grid min-h-0 flex-1 gap-6 overflow-y-auto px-6 pb-6">
        <Group title="Product">
          {product || only ? (
            <div className="grid gap-1">
              <span className="text-xs text-muted-foreground">Client</span>
              <span>{(product?.client ?? only)?.name}</span>
              {errors.clientId ? (
                <p role="alert" className="text-xs text-destructive-text">
                  {errors.clientId}
                </p>
              ) : null}
            </div>
          ) : (
            <Field
              label="Client"
              error={
                errors.clientId ??
                (context.isError && !context.data
                  ? "Your clients could not be loaded. Close this form and try again."
                  : undefined)
              }
            >
              {(control) => (
                <Combobox
                  {...control}
                  options={clients.map((c) => ({ value: c.id, label: c.name }))}
                  value={clientId}
                  // Picking the chosen one again keeps it: a product always has a client.
                  onChange={(id) => change({ ...draft, clientId: id ?? clientId }, "clientId")}
                  placeholder={context.isPending ? "Loading…" : "Choose a client"}
                  searchLabel="Search clients"
                  disabled={clients.length === 0}
                />
              )}
            </Field>
          )}
          <Field label="SKU" error={errors.sku}>
            {(control) => (
              <Input {...control} {...text("sku")} spellCheck={false} maxLength={SKU_CODE_MAX} />
            )}
          </Field>
          <Field label="Name" error={errors.name}>
            {(control) => <Input {...control} {...text("name")} maxLength={SKU_NAME_MAX} />}
          </Field>
          <Barcodes draft={draft} errors={errors} onChange={(next) => change(next, "barcodes")} />
        </Group>

        <Group title="Shipping">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Weight (lb)" error={errors.weightOz}>
              {(control) => (
                <Input {...control} {...text("pounds")} inputMode="numeric" maxLength={10} />
              )}
            </Field>
            <Field label="Weight (oz)">
              {(control) => (
                <Input
                  {...control}
                  {...(errors.weightOz ? { "aria-invalid": true } : {})}
                  {...text("ounces")}
                  inputMode="decimal"
                  maxLength={10}
                />
              )}
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-4">
            {DIMENSIONS.map(([field, label]) => (
              <Field key={field} label={label} error={errors[field]}>
                {(control) => (
                  <Input {...control} {...text(field)} inputMode="decimal" maxLength={10} />
                )}
              </Field>
            ))}
          </div>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-xs text-muted-foreground">Handling</legend>
            {HANDLING_FLAGS.map((flag) => (
              <div key={flag} className="flex items-center gap-2">
                <Checkbox
                  id={`${flagsId}-${flag}`}
                  checked={draft.handlingFlags.includes(flag)}
                  onCheckedChange={(on) =>
                    change(
                      {
                        ...draft,
                        handlingFlags: HANDLING_FLAGS.filter((f) =>
                          f === flag ? on === true : draft.handlingFlags.includes(f),
                        ),
                      },
                      "handlingFlags",
                    )
                  }
                />
                <label htmlFor={`${flagsId}-${flag}`} className="cursor-pointer text-sm">
                  {HANDLING_FLAG_LABELS[flag]}
                </label>
              </div>
            ))}
            {errors.handlingFlags ? (
              <p role="alert" className="text-xs text-destructive-text">
                {errors.handlingFlags}
              </p>
            ) : null}
          </fieldset>
        </Group>

        <Group title="Stock">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Reorder level" error={errors.reorderLevel}>
              {(control) => (
                <Input {...control} {...text("reorderLevel")} inputMode="numeric" maxLength={10} />
              )}
            </Field>
            <Field
              label="Safety stock"
              hint="Units held back from sale. Used when the client has stock control on."
              error={errors.safetyStock}
            >
              {(control) => (
                <Input {...control} {...text("safetyStock")} inputMode="numeric" maxLength={10} />
              )}
            </Field>
          </div>
        </Group>
      </div>
      <div className="grid gap-3 border-t border-border px-6 py-4">
        <FormError>{errors.form}</FormError>
        <DialogFooter>
          <DialogClose asChild>
            <Button disabled={busy}>Cancel</Button>
          </DialogClose>
          <Button ref={submit} variant="primary" type="submit" loading={busy} disabled={!hydrated}>
            {product ? "Save product" : "Create product"}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

/** The dialog around the form: it scrolls inside, with the buttons always in view. */
function ProductDialog({
  trigger,
  title,
  description,
  product,
  onSaved,
}: {
  trigger: ReactNode;
  title: string;
  description: string;
  product?: Sku;
  onSaved?: (saved?: Sku) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // A save on its way may still land, so closing must not seem to stop it.
        if (!busy) setOpen(next);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="flex max-h-11/12 max-w-lg flex-col p-0">
        <DialogHeader className="px-6 pt-6">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <ProductForm
          {...(product ? { product } : {})}
          busy={busy}
          setBusy={setBusy}
          onSaved={(saved) => {
            setOpen(false);
            onSaved?.(saved);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** "New product" (AC-15). On success: a toast, the list refreshes and its drawer opens. */
export function NewProductDialog() {
  const drawer = useDrawerParam(SKU_PARAM);
  return (
    <ProductDialog
      trigger={
        <Button variant="primary">
          <PlusIcon aria-hidden />
          New product
        </Button>
      }
      title="New product"
      description="Only the client, the SKU and the name are needed. The rest can be added later."
      onSaved={(saved) => {
        if (saved) drawer.open(saved.id);
      }}
    />
  );
}

/** "Edit" in the product drawer (AC-16): the same form, sending only what differs. */
export function EditProductDialog({ product }: { product: Sku }) {
  return (
    <ProductDialog
      trigger={<Button variant="primary">Edit</Button>}
      title="Edit product"
      description="A product stays with its client."
      product={product}
    />
  );
}
