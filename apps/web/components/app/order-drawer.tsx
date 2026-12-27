"use client";

import type { Role } from "@pns/domain";
import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Tag } from "@/components/ui/tag";
import type { useDrawerParam } from "@/lib/drawer-param";
import {
  actorText,
  channelText,
  type OrderDetail,
  problemTexts,
  shipToLines,
  sourceText,
  stockText,
  waitText,
} from "@/lib/order-detail";
import { isSavingNote } from "@/lib/note-state";
import { useOrderDetail } from "@/lib/order-detail-query";
import { ADDRESS_UNREADABLE, NO_ADDRESS, NOT_IN_CATALOG, SHOWN_IN_PART } from "@/lib/orders";
import { DetailDrawer } from "./detail-drawer";
import { LocalDate } from "./local-date";
import { OrderHistory } from "./order-history";
import { OrderNotes } from "./order-notes";
import { DrawerSection } from "./order-part";
import { ProductPhoto } from "./product-photo";
import { OrderStatusPill } from "./status-pill";

function Items({ lines }: Pick<OrderDetail, "lines">) {
  return (
    <DrawerSection title="Items">
      <ul className="grid gap-3">
        {lines.map(({ id, title, quantity, sku, externalSku }) => {
          const code = sku?.sku ?? externalSku;
          return (
            <li key={id} className="flex items-start gap-3">
              <ProductPhoto src={sku?.imageUrl ?? null} alt="" />
              <span className="grid min-w-0 flex-1 justify-items-start gap-1">
                <span className="font-medium wrap-anywhere">{title}</span>
                {code ? (
                  <span className="text-xs wrap-anywhere text-muted-foreground">{code}</span>
                ) : null}
                {sku === null ? <Tag>{NOT_IN_CATALOG}</Tag> : null}
                {sku?.status === "archived" ? <Tag>Product archived</Tag> : null}
              </span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">× {quantity}</span>
            </li>
          );
        })}
      </ul>
    </DrawerSection>
  );
}

function ShipTo({ order, masked }: { order: OrderDetail; masked: boolean }) {
  const { shipTo } = order;
  const lines = shipToLines(shipTo);
  const contact = [shipTo.phone, shipTo.email].filter(Boolean);
  const problems = problemTexts(order);
  return (
    <DrawerSection title="Ship to">
      {shipTo.unreadable ? (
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

/** Everything of the order but its notes and history, which load by themselves. */
export function OrderDetailBody({
  order,
  role,
  masked,
}: {
  order: OrderDetail;
  role: Role;
  /** This person sees customer details in part only. */
  masked: boolean;
}) {
  const wait = waitText(order);
  const { hold } = order;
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
      <Items lines={order.lines} />
      <ShipTo order={order} masked={masked} />
      <Details order={order} />
    </>
  );
}

/**
 * The order drawer (spec 0018 AC-19), opened by `?order=<id>` on both tabs. Read only but for
 * the note form. An id out of the caller's scope, of another org, missing or not a UUID all
 * show "Not available". Each name shows once: the number as the title, the client under it,
 * the store in Order details and the customer in Ship to.
 */
export function OrderDrawer({
  drawer,
  role,
  masked,
  canNote,
}: {
  drawer: ReturnType<typeof useDrawerParam>;
  role: Role;
  /** This person sees customer details in part only. */
  masked: boolean;
  canNote: boolean;
}) {
  const { id, query, state } = useOrderDetail(drawer.value);
  const order = state === "ready" ? query.data : undefined;
  const queryClient = useQueryClient();
  return (
    <DetailDrawer
      open={state !== "closed"}
      onClose={() => {
        // A note of this very order on its way may still land: closing must not seem to stop it.
        if (id === null || !isSavingNote(queryClient, id)) drawer.close();
      }}
      wide
      title={order ? order.number : "Order"}
      description={order ? order.client.name : undefined}
      state={state === "closed" ? "loading" : state}
      error={query.error}
      onRetry={() => void query.refetch()}
    >
      {order && id ? (
        <>
          <OrderDetailBody order={order} role={role} masked={masked} />
          <OrderNotes key={id} orderId={id} role={role} canNote={canNote} />
          <OrderHistory key={`history-${id}`} orderId={id} role={role} />
        </>
      ) : null}
    </DetailDrawer>
  );
}
