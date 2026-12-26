"use client";

import { SHIP_TO_REGIONS } from "@pns/domain/browser";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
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
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, messageOf } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema } from "@/lib/context";
import { useHydrated } from "@/lib/hydrated";
import { formIsOpen, useOpenForm } from "@/lib/open-form";
import {
  clientOf,
  EMPTY_ORDER_DRAFT,
  MAY_EXIST,
  orderCreateResultSchema,
  type OrderDraft,
  type OrderErrors,
  orderErrors,
  orderKeys,
  type OrderProduct,
  readOrder,
  savedText,
  saveUnclear,
  SHIP_TO_MAX,
  type ShipToField,
  unclearText,
  withoutErrors,
} from "@/lib/orders";
import { SEARCH_MAX, searchText, skuKeys, skuListSchema, skusUrl } from "@/lib/skus";
import { cn } from "@/lib/utils";
import { Combobox } from "./combobox";
import { ProductPhoto } from "./product-photo";

/** How long typing rests before the product search runs. */
const SEARCH_DELAY_MS = 250;

const STATES = SHIP_TO_REGIONS.map(({ code, name }) => ({
  value: code,
  label: `${name} (${code})`,
}));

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

/** The search and its results. Mounted per opening, so each one starts empty. */
function ProductSearch({
  clientId,
  taken,
  onPick,
}: {
  clientId: string;
  taken: ReadonlySet<string>;
  onPick: (product: OrderProduct) => void;
}) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const typed = searchText(text);
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const filter = { q, clientId };
  const found = useQuery({
    // The Products page's first page of the same search, so both share one answer.
    queryKey: [...skuKeys.list(filter), null],
    queryFn: () => api(skusUrl(null, filter), { schema: skuListSchema, keepsPage: formIsOpen }),
  });
  // Never the results of an earlier text: Enter right after typing would pick a wrong product.
  const ready = q === typed && !found.isPending;
  const products = ready ? (found.data?.items ?? []).filter((p) => !taken.has(p.id)) : [];
  const note = !ready
    ? "Searching…"
    : found.isError
      ? messageOf(found.error)
      : products.length === 0
        ? q
          ? "No product matches."
          : "No products to add."
        : found.data?.nextCursor
          ? "Type to find more."
          : null;
  return (
    <Command shouldFilter={false}>
      <CommandInput
        aria-label="Search products"
        placeholder="SKU, name or barcode…"
        maxLength={SEARCH_MAX}
        value={text}
        onValueChange={setText}
      />
      <CommandList aria-busy={!ready}>
        <CommandGroup>
          {products.map((p) => (
            <CommandItem key={p.id} value={p.id} onSelect={() => onPick(p)}>
              <ProductPhoto src={p.imageUrl} alt="" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{p.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{p.sku}</span>
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
      {note ? (
        <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
          {note}
        </p>
      ) : null}
    </Command>
  );
}

/** The products of the order: add one, set how many, take one off. */
function Lines({
  clientId,
  lines,
  errors,
  onChange,
}: {
  clientId: string | null;
  lines: OrderDraft["lines"];
  errors: OrderErrors;
  /** `path` is what changed, so its errors go. */
  onChange: (lines: OrderDraft["lines"], path: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const taken = useMemo(() => new Set(lines.map((l) => l.product.id)), [lines]);
  const note = clientId === null ? "Choose a client first." : errors.lines;
  return (
    <div className="grid gap-3">
      {lines.length > 0 ? (
        <ul aria-label="Products on this order" className="grid gap-3">
          {lines.map(({ product, quantity }, i) => {
            const error = errors[`lines.${i}.skuId`] ?? errors[`lines.${i}.quantity`];
            const field = `${id}-${product.id}`;
            return (
              <li key={product.id} className="grid gap-1">
                <div className="flex items-end gap-3">
                  <ProductPhoto src={product.imageUrl} alt="" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={product.name}>
                      {product.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {product.sku}
                    </span>
                  </span>
                  <span className="grid w-20 shrink-0 gap-1">
                    <Label htmlFor={field}>Quantity</Label>
                    <Input
                      id={field}
                      aria-label={`Quantity of ${product.name}`}
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={7}
                      value={quantity}
                      {...(error
                        ? { "aria-invalid": true, "aria-describedby": `${field}-error` }
                        : {})}
                      onChange={(e) =>
                        onChange(
                          lines.map((l, j) => (j === i ? { ...l, quantity: e.target.value } : l)),
                          `lines.${i}.quantity`,
                        )
                      }
                    />
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${product.name}`}
                    onClick={() => {
                      onChange(
                        lines.filter((_, j) => j !== i),
                        "lines",
                      );
                      // The button is gone; keep the keyboard close by.
                      add.current?.focus();
                    }}
                  >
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
          })}
        </ul>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={add}
            className="justify-self-start"
            disabled={clientId === null}
            aria-describedby={note ? `${id}-note` : undefined}
            data-invalid={errors.lines ? true : undefined}
          >
            <PlusIcon aria-hidden />
            Add product
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0">
          {clientId ? (
            <ProductSearch
              clientId={clientId}
              taken={taken}
              onPick={(product) => {
                onChange([...lines, { product, quantity: "1" }], "lines");
                setOpen(false);
              }}
            />
          ) : null}
        </PopoverContent>
      </Popover>
      {note ? (
        <p
          id={`${id}-note`}
          className={cn(
            "text-xs",
            errors.lines && clientId ? "text-destructive-text" : "text-muted-foreground",
          )}
        >
          {note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Where the form stands. `unclear`: a save got no clear answer, so the order may exist. The
 * fields stay locked and the one thing to do is to ask again, with the same key and body.
 */
type Phase = "editing" | "saving" | "unclear";

/**
 * The New order form (spec 0016 AC-15 to AC-20, slice 1): a complete order with products of
 * the client's catalog. It checks the API's own rules before it sends.
 */
function OrderForm({
  phase,
  setPhase,
  onSaved,
}: {
  phase: Phase;
  setPhase: (phase: Phase) => void;
  /** Only while the form is still there; the form shows the toast itself either way. */
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState(EMPTY_ORDER_DRAFT);
  const [errors, setErrors] = useState<OrderErrors>({});
  // One key per opening: every save of this form is the same order (AC-19).
  const [key] = useState(() => crypto.randomUUID());
  /** The body of the save whose outcome is not known; only this one is sent again. */
  const unsure = useRef<object>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  // An order that may exist leaves a warning as its form closes, which must stay on screen.
  useOpenForm(() => phase === "unclear");

  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema, keepsPage: formIsOpen }),
  });
  const [picked] = useClientPick();
  // The pick as it was when the form opened: another tab may change it since.
  const [stored] = useState(picked);
  const clients = context.data?.clients ?? [];
  const { clientId, fixed } = clientOf(draft, context.data?.clients, stored);

  // A save can outlive its form: Back leaves the page.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Takes a change, and drops the errors of what changed. */
  function change(next: Partial<OrderDraft>, path: string) {
    setDraft((before) => ({ ...before, ...next }));
    setErrors((before) => withoutErrors(before, path));
  }

  function text(field: ShipToField) {
    return {
      name: field,
      // The person's own address book is not the customer's address.
      autoComplete: "off",
      maxLength: SHIP_TO_MAX,
      value: draft.shipTo[field],
      onChange: (e: { target: { value: string } }) =>
        change({ shipTo: { ...draft.shipTo, [field]: e.target.value } }, `shipTo.${field}`),
    };
  }

  function show(next: OrderErrors, nextPhase: Phase) {
    // Drawn at once, with the fields usable again, so the first one with an error can take
    // focus and be brought into view.
    flushSync(() => {
      setPhase(nextPhase);
      setErrors(next);
    });
    if (nextPhase === "editing") {
      const wrong = "[aria-invalid=true], [data-invalid=true]"; // token-exempt: selector, not a class
      const field = form.current?.querySelector<HTMLElement>(wrong);
      field?.focus({ preventScroll: true });
      // The whole field, so its message under it is in view too, not only the box.
      const whole = field?.closest("[data-slot=field], li"); // token-exempt: selector, not a class
      (whole ?? field)?.scrollIntoView({ block: "center" });
    }
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (phase === "saving") return;
    const again = phase === "unclear";
    let body = unsure.current;
    if (!again || !body) {
      const read = readOrder({ ...draft, clientId });
      if (!read.ok) {
        show(read.errors, "editing");
        return;
      }
      body = read.body;
    }
    // The fields go inert while the save runs, so focus waits on the button.
    submit.current?.focus();
    setPhase("saving");
    setErrors({});
    const refreshLists = () =>
      queryClient.invalidateQueries({ queryKey: orderKeys.lists, refetchType: "active" });
    let result;
    try {
      result = await api("/api/v1/orders", {
        method: "POST",
        body,
        idempotencyKey: key,
        schema: orderCreateResultSchema,
      });
    } catch (error) {
      const unclear = saveUnclear(error, again);
      unsure.current = unclear ? body : undefined;
      if (unclear) void refreshLists();
      if (!mounted.current) {
        toast.error(unclear ? MAY_EXIST : `Order not saved. ${messageOf(error)}`);
      } else if (unclear) {
        show({ form: unclearText(error) }, "unclear");
      } else {
        show(orderErrors(error), "editing");
      }
      return;
    }
    // A list still on its way may be from before this save: its answer is dropped.
    await queryClient.cancelQueries({ queryKey: orderKeys.lists });
    void refreshLists();
    toast.success(savedText(result));
    if (!mounted.current) return;
    setPhase("editing");
    onSaved();
  }

  const saving = phase === "saving";
  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={(e) => void onSubmit(e)}
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Inert while a save runs or its outcome is not known: a change would not be part of it. */}
      <div
        inert={phase !== "editing"}
        className="grid min-h-0 flex-1 gap-6 overflow-y-auto px-6 pb-6"
      >
        {fixed ? (
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Client</span>
            <span>{fixed.name}</span>
            {errors.clientId ? (
              <p role="alert" className="text-xs text-destructive-text">
                {errors.clientId}
              </p>
            ) : null}
          </div>
        ) : (
          <Field
            label="Client"
            hint={
              draft.lines.length > 0
                ? "To change the client, remove the products from this order first."
                : undefined
            }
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
                // Picking the chosen one again keeps it: an order always has a client.
                onChange={(id) => change({ clientId: id ?? clientId }, "clientId")}
                placeholder={context.isPending ? "Loading…" : "Choose a client"}
                searchLabel="Search clients"
                disabled={clients.length === 0 || draft.lines.length > 0}
              />
            )}
          </Field>
        )}

        <Group title="Products">
          <Lines
            clientId={clientId}
            lines={draft.lines}
            errors={errors}
            // The products are this client's, so the client is fixed until the last one is gone.
            onChange={(lines, path) =>
              change({ lines, linesClientId: lines.length > 0 ? clientId : null }, path)
            }
          />
        </Group>

        <Group title="Ship to">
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
                  value={draft.shipTo.region || null}
                  onChange={(code) =>
                    change({ shipTo: { ...draft.shipTo, region: code ?? "" } }, "shipTo.region")
                  }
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
        </Group>
      </div>
      <div className="grid gap-3 border-t border-border px-6 py-4">
        <FormError>{errors.form}</FormError>
        <DialogFooter>
          {phase === "unclear" ? null : (
            <DialogClose asChild>
              <Button disabled={saving}>Cancel</Button>
            </DialogClose>
          )}
          <Button
            ref={submit}
            variant="primary"
            type="submit"
            loading={saving}
            disabled={!hydrated}
          >
            {phase === "unclear" ? "Check again" : "Create order"}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

/** "New order" (AC-15): the page's one main action, for a caller holding `orders.create`. */
export function NewOrderDialog() {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("editing");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // A save on its way may still land, so closing must not seem to stop it.
        if (phase === "saving") return;
        if (!next && phase === "unclear") toast.error(MAY_EXIST);
        // On opening, not on closing: a form on its way out still knows that it was unclear.
        if (next) setPhase("editing");
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="primary">
          <PlusIcon aria-hidden />
          New order
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-11/12 max-w-lg flex-col p-0">
        <DialogHeader className="px-6 pt-6">
          <DialogTitle>New order</DialogTitle>
          <DialogDescription>
            Ships inside the United States. Phone and email are optional.
          </DialogDescription>
        </DialogHeader>
        <OrderForm phase={phase} setPhase={setPhase} onSaved={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
