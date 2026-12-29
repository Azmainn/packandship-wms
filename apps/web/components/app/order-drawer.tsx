"use client";

import type { Role } from "@pns/domain";
import type { Me } from "@pns/shared";
import { useQueryClient } from "@tanstack/react-query";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import type { useDrawerParam } from "@/lib/drawer-param";
import {
  actorText,
  channelText,
  lineStockText,
  type OrderDetail,
  problemTexts,
  shipToLines,
  sourceText,
  stockText,
  waitText,
} from "@/lib/order-detail";
import { isSavingNote } from "@/lib/note-state";
import { editOpeners, type EditPart } from "@/lib/order-edit";
import { isSavingEdit, type OrderEdit, useOrderEdit } from "@/lib/order-edit-state";
import { useOrderDetail } from "@/lib/order-detail-query";
import type { OrderAction } from "@/lib/order-actions";
import { ADDRESS_UNREADABLE, NO_ADDRESS, NOT_IN_CATALOG, SHOWN_IN_PART } from "@/lib/orders";
import { watchStockAnswer } from "@/lib/stock-answer";
import { DetailDrawer } from "./detail-drawer";
import { LocalDate } from "./local-date";
import { OrderActionDialog, orderActionButtons } from "./order-action-dialog";
import { OrderAddressForm } from "./order-address-form";
import { OrderHistory } from "./order-history";
import { OrderItemsForm } from "./order-items-form";
import { OrderLineMatch } from "./order-line-match";
import { OrderNotes } from "./order-notes";
import { DrawerSection } from "./order-part";
import { ProductPhoto } from "./product-photo";
import { OrderStatusPill } from "./status-pill";

type Line = OrderDetail["lines"][number];

/** A button that opens a form in place of the part it stands in (spec 0019 AC-12). */
function Opener({ part, children }: { part: EditPart; children: string }) {
  const edit = useContext(EditContext);
  return (
    <Button
      size="sm"
      data-edit-part={part.kind === "line" ? part.lineId : part.kind}
      onClick={() => edit?.open(part)}
    >
      {children}
    </Button>
  );
}

function Item({
  line,
  status,
  canMatch,
}: {
  line: Line;
  status: OrderDetail["status"];
  canMatch: boolean;
}) {
  const stock = lineStockText(line, status);
  const { id, title, quantity, sku, externalSku } = line;
  // The typed words stay the title, so a product with another name says which one it is.
  const code = sku
    ? [sku.sku, sku.name === title ? null : sku.name].filter(Boolean).join(" · ")
    : externalSku;
  return (
    <>
      <ProductPhoto src={sku?.imageUrl ?? null} alt="" />
      <span className="grid min-w-0 flex-1 justify-items-start gap-1">
        <span className="font-medium wrap-anywhere">{title}</span>
        {code ? <span className="text-xs wrap-anywhere text-muted-foreground">{code}</span> : null}
        {sku === null ? <Tag>{NOT_IN_CATALOG}</Tag> : null}
        {sku?.status === "archived" ? <Tag>Product archived</Tag> : null}
        {stock ? <Tag className="tabular-nums">{stock}</Tag> : null}
        {canMatch ? <Opener part={{ kind: "line", lineId: id }}>Match product</Opener> : null}
      </span>
      <span className="shrink-0 whitespace-nowrap tabular-nums">× {quantity}</span>
    </>
  );
}

function Items({ order, openers }: { order: OrderDetail; openers: Openers }) {
  const edit = useContext(EditContext);
  const part = edit?.state?.part;
  if (edit?.state && part?.kind === "items") {
    return (
      <DrawerSection title="Items">
        <OrderItemsForm edit={edit} state={edit.state} order={order} />
      </DrawerSection>
    );
  }
  return (
    <DrawerSection title="Items">
      <ul className="grid gap-3">
        {order.lines.map((line) => (
          <li key={line.id} className="flex items-start gap-3">
            {edit?.state && part?.kind === "line" && part.lineId === line.id ? (
              <div className="min-w-0 flex-1">
                <OrderLineMatch edit={edit} state={edit.state} order={order} line={line} />
              </div>
            ) : (
              <Item line={line} status={order.status} canMatch={openers.lines.has(line.id)} />
            )}
          </li>
        ))}
      </ul>
      {openers.items === "edit" ? (
        <div>
          <Opener part={{ kind: "items" }}>Edit items</Opener>
        </div>
      ) : openers.items === "in-store" ? (
        <p className="text-muted-foreground">Change items in the store</p>
      ) : null}
    </DrawerSection>
  );
}

function ShipTo({
  order,
  masked,
  openers,
}: {
  order: OrderDetail;
  masked: boolean;
  openers: Openers;
}) {
  const edit = useContext(EditContext);
  const { shipTo } = order;
  const lines = shipToLines(shipTo);
  const contact = [shipTo.phone, shipTo.email].filter(Boolean);
  const problems = problemTexts(order);
  const form = edit?.state?.part.kind === "address" ? edit.state : null;
  return (
    <DrawerSection title="Ship to">
      {form ? null : shipTo.unreadable ? (
        <p>{ADDRESS_UNREADABLE}</p>
      ) : lines.length + contact.length === 0 ? (
        <p className="text-muted-foreground">{NO_ADDRESS}</p>
      ) : (
        <address className="wrap-anywhere not-italic">
          {[...lines, ...contact].map((line, i) => (
            <span key={i} className="block">
              {line}
            </span>
          ))}
          {masked ? (
            <span className="block text-xs text-muted-foreground">{SHOWN_IN_PART}</span>
          ) : null}
        </address>
      )}
      {problems.length > 0 ? (
        <div className="grid gap-1">
          <p className="text-xs text-muted-foreground">Missing or not valid</p>
          <ul className="list-disc pl-4">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {edit && form ? (
        <OrderAddressForm edit={edit} state={form} orderVersion={order.orderVersion} />
      ) : null}
      {openers.address ? (
        <div>
          <Opener part={{ kind: "address" }}>Edit address</Opener>
        </div>
      ) : null}
    </DrawerSection>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

function Details({ order }: { order: OrderDetail }) {
  const channel = channelText(order.store);
  return (
    <DrawerSection title="Order details">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
        <Detail label="Store">
          {order.store.name}
          {channel ? <span className="block text-xs text-muted-foreground">{channel}</span> : null}
        </Detail>
        <Detail label="Source">{sourceText(order)}</Detail>
        <Detail label="Placed">
          <LocalDate iso={order.placedAt} withTime />
        </Detail>
        <Detail label="Stock">{stockText(order)}</Detail>
        {order.payment.gated ? (
          <Detail label="Paid on the store">{order.payment.paid ? "Yes" : "No"}</Detail>
        ) : null}
        {order.servicePromise ? (
          <Detail label="Service promise">{order.servicePromise}</Detail>
        ) : null}
        {order.tags.length > 0 ? (
          <Detail label="Tags">
            <span className="flex flex-wrap gap-1">
              {order.tags.map((tag, i) => (
                <Tag key={i} className="h-auto min-h-6 shrink whitespace-normal">
                  {tag}
                </Tag>
              ))}
            </span>
          </Detail>
        ) : null}
      </dl>
    </DrawerSection>
  );
}

/** The open form of the order on screen; null for a person who may not edit one. */
const EditContext = createContext<OrderEdit | null>(null);
type Openers = ReturnType<typeof editOpeners>;

function Body({ order, role, masked }: { order: OrderDetail; role: Role; masked: boolean }) {
  const edit = useContext(EditContext);
  const wait = waitText(order);
  const { hold } = order;
  const part = edit?.state?.part;
  const openers = editOpeners(order, {
    canEdit: edit !== null,
    // The form of a line that is gone has no place to show, and must not hide the others.
    formIsOpen:
      part?.kind === "address" ||
      part?.kind === "items" ||
      (part?.kind === "line" && order.lines.some((line) => line.id === part.lineId)),
  });
  return (
    <>
      <div className="grid gap-2">
        <OrderStatusPill status={order.status} />
        {wait ? (
          <div>
            <p>{wait}</p>
            {order.status === "ON_HOLD" && hold ? (
              <p className="text-xs text-muted-foreground">
                Since <LocalDate iso={hold.at} withTime /> · {actorText(hold.by, role)}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <Items order={order} openers={openers} />
      <ShipTo order={order} masked={masked} openers={openers} />
      <Details order={order} />
    </>
  );
}

function EditableBody(props: ComponentProps<typeof Body>) {
  const edit = useOrderEdit(props.order);
  // A form that goes away held the focus: it goes back to the button that opened it, or, once
  // the part is complete, to the drawer.
  const part = edit.state?.part;
  const last = useRef(part);
  useEffect(() => {
    const was = last.current;
    last.current = part;
    if (part || !was) return;
    const drawer = document.querySelector<HTMLElement>("[data-slot=detail-drawer]"); // token-exempt: selector, not a class
    const active = document.activeElement;
    if (active !== document.body && active !== drawer) return;
    const buttons = drawer?.querySelectorAll<HTMLElement>("[data-edit-part]"); // token-exempt: selector, not a class
    const at = was.kind === "line" ? was.lineId : was.kind;
    const opener = [...(buttons ?? [])].find((button) => button.dataset.editPart === at);
    (opener ?? drawer)?.focus();
  }, [part]);
  return (
    <EditContext value={edit}>
      <Body {...props} />
    </EditContext>
  );
}

/** Everything of the order but its notes and history, which load by themselves. */
export function OrderDetailBody({
  canEdit = false,
  ...props
}: ComponentProps<typeof Body> & {
  /** The caller holds `orders.edit`: the address and the items can be edited here. */
  canEdit?: boolean;
}) {
  return canEdit ? <EditableBody {...props} /> : <Body {...props} />;
}

/**
 * The order drawer (spec 0018 AC-19), opened by `?order=<id>` on every tab. Read only but for
 * the note form, the ones that edit the order (specs 0019 and 0028) and the actions of its footer,
 * which stop an order and end the stop (spec 0023 AC-12). An id out of the caller's scope, of
 * another org, missing or not a UUID all show "Not available". Each name shows once: the number
 * as the title, the client under it, the store in Order details and the customer in Ship to.
 */
export function OrderDrawer({
  drawer,
  role,
  masked,
  canNote,
  canEdit = false,
  permissions,
}: {
  drawer: ReturnType<typeof useDrawerParam>;
  role: Role;
  /** This person sees customer details in part only. */
  masked: boolean;
  canNote: boolean;
  canEdit?: boolean;
  permissions: Me["permissions"];
}) {
  const { id, query, state } = useOrderDetail(drawer.value);
  const order = state === "ready" ? query.data : undefined;
  const queryClient = useQueryClient();
  // An order that awaits its stock answer shows it as soon as it is there (spec 0021 AC-24).
  useEffect(() => {
    if (order) watchStockAnswer(queryClient, order);
  }, [queryClient, order]);
  const me = { permissions };
  /** The open action, with the order as the person saw it. */
  const [acting, setActing] = useState<{ action: OrderAction; order: OrderDetail } | null>(null);
  // Back, or another order: the dialog goes with the drawer it was opened from.
  if (acting && acting.order.id !== id) setActing(null);
  return (
    <>
      <DetailDrawer
        open={state !== "closed"}
        onClose={() => {
          // A save of this very order on its way may still land: closing must not seem to stop it.
          const saving =
            id !== null && (isSavingNote(queryClient, id) || isSavingEdit(queryClient, id));
          if (!saving) drawer.close();
        }}
        wide
        title={order ? order.number : "Order"}
        description={order ? order.client.name : undefined}
        state={state === "closed" ? "loading" : state}
        error={query.error}
        onRetry={() => void query.refetch()}
        footer={
          order ? orderActionButtons(order, me, (action) => setActing({ action, order })) : null
        }
      >
        {order && id ? (
          <>
            <OrderDetailBody
              key={`body-${id}`}
              order={order}
              role={role}
              masked={masked}
              canEdit={canEdit}
            />
            <OrderNotes key={id} orderId={id} role={role} canNote={canNote} />
            <OrderHistory key={`history-${id}`} orderId={id} role={role} />
          </>
        ) : null}
      </DetailDrawer>
      {acting && acting.order.id === id ? (
        // Beside the drawer: a read behind it must not take the form with it.
        <OrderActionDialog {...acting} me={me} onClose={() => setActing(null)} />
      ) : null}
    </>
  );
}
