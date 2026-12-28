"use client";

import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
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
import { Tag } from "@/components/ui/tag";
import { api, endedAfterUnclear, messageOf } from "@/lib/api";
import {
  CLIENT_COOKIE,
  ME_CONTEXT_KEY,
  meContextSchema,
  readCookie,
  selectedClientId,
} from "@/lib/context";
import { useHydrated } from "@/lib/hydrated";
import type { OrderDetail } from "@/lib/order-detail";
import { useOpenForm } from "@/lib/use-open-form";
import {
  clientOf,
  describedLine,
  EMPTY_ORDER_DRAFT,
  inactiveProducts,
  leavesOut,
  INCOMPLETE_WARNING,
  lineName,
  MAY_EXIST,
  NOT_IN_CATALOG,
  orderCreateResultSchema,
  type OrderDraft,
  type OrderErrors,
  orderErrors,
  orderKeys,
  type OrderLine,
  productLine,
  readOrder,
  savedToast,
  saveUnclear,
  unclearText,
  withoutErrors,
} from "@/lib/orders";
import { awaitsStockAnswer, stockAnswerSlow, watchStockAnswer } from "@/lib/stock-answer";
import { cn } from "@/lib/utils";
import { AddressFields } from "./address-fields";
import { Combobox } from "./combobox";
import { ProductPhoto } from "./product-photo";
import { ProductPicker } from "./product-picker";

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
  const taken = useMemo(() => new Set(lines.flatMap((l) => l.product?.id ?? [])), [lines]);
  const note = clientId === null ? "Choose a client first." : errors.lines;
  const addLine = (line: OrderLine) => {
    onChange([...lines, line], "lines");
    setOpen(false);
  };
  return (
    <div className="grid gap-3">
      {lines.length > 0 ? (
        <ul aria-label="Products on this order" className="grid gap-3">
          {lines.map(({ id: lineId, product, title, quantity }, i) => {
            const wrongQuantity = errors[`lines.${i}.quantity`];
            const wrongLine = errors[`lines.${i}.skuId`] ?? errors[`lines.${i}.description`];
            const error = [wrongQuantity, wrongLine].filter(Boolean).join(" ");
            const field = `${id}-${lineId}`;
            const name = lineName(lines, i);
            return (
              <li key={lineId} className="grid gap-1">
                <div className="flex items-end gap-3">
                  <ProductPhoto src={product?.imageUrl ?? null} alt="" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={title}>
                      {title}
                    </span>
                    {product ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {product.sku}
                      </span>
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
                      {...(wrongQuantity ? { "aria-invalid": true } : {})}
                      // The line is wrong, not its quantity, but this is where focus goes:
                      // it reads the message, and Enter here never takes the line off.
                      data-invalid={wrongLine ? true : undefined}
                      {...(error ? { "aria-describedby": `${field}-error` } : {})}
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
                    aria-label={`Remove ${name}`}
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
            <ProductPicker
              clientId={clientId}
              taken={taken}
              onPick={(product) => addLine(productLine(product))}
              onDescribe={(text) => addLine(describedLine(crypto.randomUUID(), text))}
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
 * The New order form (spec 0016 AC-15 to AC-20): products of the client's catalog, or
 * described ones, and where they go. It checks the API's own rules before it sends. "Create
 * order" never saves an order that cannot ship; the form then says why, and "Save anyway"
 * does.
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
  /** The person was told that the order can't ship yet, until it can. */
  const [warned, setWarned] = useState(false);
  /** The warning is read out as it appears, and not again for each thing the person types. */
  const [warnings, setWarnings] = useState({ shown: 0, aloud: false });
  /** Products that the server said are no longer active. */
  const [inactive, setInactive] = useState<ReadonlySet<string>>(new Set());
  // One key per opening: every save of this form is the same order (AC-19).
  const [key] = useState(() => crypto.randomUUID());
  /** The body of the save whose outcome is not known; only this one is sent again. */
  const unsure = useRef<object>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const saveAnyway = useRef<HTMLButtonElement>(null);
  /** What started the running save: "Create order", "Save anyway" or "Check again". */
  const [from, setFrom] = useState<"create" | "anyway" | "again">("create");
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const router = useRouter();
  /** True from the start of a save until a clear answer. */
  const unsettled = useRef(false);
  // An order that may exist leaves a warning as its form closes, which must stay on screen.
  useOpenForm(true, () => unsettled.current);

  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const [picked, setPick] = useClientPick();
  // The pick as it was when the form opened: another tab may change it since.
  const [stored] = useState(picked);
  const clients = context.data?.clients ?? [];
  const { clientId, fixed } = clientOf(draft, context.data?.clients, stored);
  const reading = warned ? readOrder({ ...draft, clientId }, inactive) : null;
  /** Why the order can't ship yet; null as soon as it can, or can't be saved at all. */
  const reasons = reading?.kind === "incomplete" ? reading.reasons : null;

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
    if (warnings.aloud) setWarnings({ ...warnings, aloud: false });
    // Complete now: a later gap is a new one, and gets its own warning on Create order.
    if (warned && readOrder({ ...draft, clientId, ...next }, inactive).kind === "complete") {
      setWarned(false);
    }
  }

  /** Warns, or stops warning: "Save anyway" and why the order can't ship. */
  function warn(on: boolean) {
    setWarned(on);
    if (on) setWarnings(({ shown }) => ({ shown: shown + 1, aloud: true }));
  }

  function show(next: OrderErrors, nextPhase: Phase) {
    // Drawn at once, with the fields usable again, so the first one with an error can take
    // focus and be brought into view.
    flushSync(() => {
      setPhase(nextPhase);
      setErrors(next);
    });
    // "Save anyway" is gone now, and the one thing left to do is here.
    if (nextPhase === "unclear") submit.current?.focus();
    if (nextPhase === "editing") {
      const wrong = "[aria-invalid=true], [data-invalid=true]"; // token-exempt: selector, not a class
      const field = form.current?.querySelector<HTMLElement>(wrong);
      field?.focus({ preventScroll: true });
      // The whole field, so its message under it is in view too, not only the box.
      const whole = field?.closest("[data-slot=field], li"); // token-exempt: selector, not a class
      (whole ?? field)?.scrollIntoView({ block: "center" });
    }
  }

  async function save(anyway: boolean) {
    if (phase === "saving") return;
    const again = phase === "unclear";
    let body = unsure.current;
    if (!again || !body) {
      const read = readOrder({ ...draft, clientId }, inactive);
      if (read.kind === "refused" || (read.kind === "incomplete" && !anyway)) {
        warn(read.kind === "incomplete");
        show(read.errors, "editing");
        return;
      }
      body = { ...read.body, allowIncomplete: read.kind === "incomplete" };
    }
    // The fields go inert while the save runs, so focus waits on the button.
    (anyway ? saveAnyway : submit).current?.focus();
    setFrom(again ? "again" : anyway ? "anyway" : "create");
    setPhase("saving");
    unsettled.current = true;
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
      unsettled.current = unclear;
      if (unclear) void refreshLists();
      if (!mounted.current) {
        // An ended session after an unclear try says all there is to say.
        const refused = endedAfterUnclear(error)
          ? messageOf(error)
          : `Order not saved. ${messageOf(error)}`;
        toast.error(unclear ? MAY_EXIST : refused);
      } else if (unclear) {
        show({ form: unclearText(error) }, "unclear");
      } else {
        const gone = inactiveProducts(error, draft.lines);
        if (gone.length > 0) {
          setInactive((before) => new Set([...before, ...gone]));
          warn(true);
        }
        show(orderErrors(error, draft.lines), "editing");
      }
      return;
    }
    unsettled.current = false;
    // A list still on its way may be from before this save: its answer is dropped.
    await queryClient.cancelQueries({ queryKey: orderKeys.lists });
    void refreshLists();
    // Read at the moment it counts: the person may change it while the form or the toast is open.
    const pickNow = () => selectedClientId(clients, readCookie(CLIENT_COOKIE));
    const { text: saved, view } = savedToast(result);
    const savedFor = result.order.client.id;
    const action = (
      <Button
        size="sm"
        onClick={() => {
          toast.dismiss(id);
          // Or the list it leads to would leave this very order out.
          if (leavesOut(pickNow(), savedFor)) setPick(savedFor);
          router.push(view);
        }}
      >
        View
      </Button>
    );
    // Two lines and a button take longer to read and reach than the usual 4 seconds.
    const duration = 10_000;
    const checking = result.created && awaitsStockAnswer(result.order);
    // While its stock is checked the toast stays, and then says how that went (spec 0021).
    const id = toast.success(saved, { duration: checking ? Infinity : duration, action });
    const tell = (answer: OrderDetail | null) => {
      const { number } = result.order;
      const text = answer
        ? savedToast({ order: answer, created: true }).text
        : stockAnswerSlow(number);
      toast.success(text, { id, duration, action });
    };
    watchStockAnswer(queryClient, result.order, checking ? tell : undefined);
    if (!mounted.current) return;
    setPhase("editing");
    onSaved();
  }

  const saving = phase === "saving";
  /** The order may exist: from the unclear answer on, also while "Check again" runs. */
  const asking = phase === "unclear" || (saving && from === "again");
  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void save(false);
      }}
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
              draft.linesClientId !== null
                ? "To change the client, remove its products from this order first."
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
                disabled={clients.length === 0 || draft.linesClientId !== null}
              />
            )}
          </Field>
        )}

        <Group title="Products">
          <Lines
            clientId={clientId}
            lines={draft.lines}
            errors={errors}
            // A product is this client's, so the client is fixed until the last one is gone. A
            // described line belongs to no catalog, and moves along to another client.
            onChange={(lines, path) => {
              const holdsProduct = lines.some((line) => line.product);
              change({ lines, linesClientId: holdsProduct ? clientId : null }, path);
              // A product taken off is forgotten: it may be active again when it comes back.
              setInactive((before) => {
                const kept = [...before].filter((id) => lines.some((l) => l.product?.id === id));
                return kept.length === before.size ? before : new Set(kept);
              });
            }}
          />
        </Group>

        <Group title="Ship to">
          <AddressFields
            values={draft.shipTo}
            errors={errors}
            onChange={(field, value) =>
              change({ shipTo: { ...draft.shipTo, [field]: value } }, `shipTo.${field}`)
            }
          />
        </Group>
      </div>
      <div className="grid gap-3 border-t border-border px-6 py-4">
        <FormError>{errors.form}</FormError>
        {reasons !== null && !asking ? (
          <div
            // A new one each time, or a warning given twice would be read out once.
            key={warnings.shown}
            data-slot="order-warning"
            role={warnings.aloud ? "alert" : undefined}
            className="grid gap-1 text-sm"
          >
            <p className="font-medium">This order can&apos;t ship yet: {reasons}</p>
            <p className="text-muted-foreground">{INCOMPLETE_WARNING}</p>
          </div>
        ) : null}
        <DialogFooter>
          {asking ? null : (
            <DialogClose asChild>
              <Button disabled={saving}>Cancel</Button>
            </DialogClose>
          )}
          {reasons !== null && !asking ? (
            <Button
              ref={saveAnyway}
              loading={saving && from === "anyway"}
              disabled={saving && from !== "anyway"}
              onClick={() => void save(true)}
            >
              Save anyway
            </Button>
          ) : null}
          <Button
            ref={submit}
            variant="primary"
            type="submit"
            loading={saving && from !== "anyway"}
            disabled={!hydrated || (saving && from === "anyway")}
          >
            {asking ? "Check again" : "Create order"}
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
        setPhase("editing");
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
