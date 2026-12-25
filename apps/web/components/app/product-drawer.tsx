"use client";

import { HANDLING_FLAG_LABELS } from "@pns/domain/browser";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Tag } from "@/components/ui/tag";
import { api } from "@/lib/api";
import { drawerStateOf, recordIdParam, useDrawerParam } from "@/lib/drawer-param";
import { dimensionsText, type Sku, SKU_PARAM, skuKeys, skuSchema } from "@/lib/skus";
import { cn } from "@/lib/utils";
import { DetailDrawer } from "./detail-drawer";
import { LocalDate } from "./local-date";
import { Weight } from "./money";
import { EditProductDialog } from "./product-form-dialog";
import { ProductPhoto } from "./product-photo";

const NOT_SET = <span className="text-muted-foreground">Not set</span>;

function Detail({
  label,
  wide = false,
  children,
}: {
  label: string;
  /** Takes the whole row: a list that can grow long. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("grid min-w-0 content-start gap-1", wide && "col-span-2")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

/** Several short values as tags, or "Not set". */
function Tags({ values }: { values: readonly string[] }) {
  if (values.length === 0) return NOT_SET;
  return (
    <ul className="flex flex-wrap gap-2">
      {values.map((v) => (
        <li key={v} className="max-w-full">
          <Tag>
            <span className="truncate">{v}</span>
          </Tag>
        </li>
      ))}
    </ul>
  );
}

/** The drawer's body, under the name in its title: read only; changes go through Edit. */
export function ProductDetailBody({ product: p }: { product: Sku }) {
  return (
    <div className="grid gap-6">
      <div className="flex items-start gap-4">
        <ProductPhoto src={p.imageUrl} alt="" size={64} />
        <div className="grid min-w-0 flex-1 gap-3">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
            <Detail label="SKU">{p.sku}</Detail>
            <Detail label="Client">{p.client.name}</Detail>
          </dl>
          {p.status === "archived" ? <Tag>Archived</Tag> : null}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
        <Detail label="Weight">
          {p.weightOz === null ? NOT_SET : <Weight ounces={p.weightOz} />}
        </Detail>
        <Detail label="Dimensions">{dimensionsText(p) ?? NOT_SET}</Detail>
        <Detail label="Barcodes" wide>
          <Tags values={p.barcodes} />
        </Detail>
        <Detail label="Handling" wide>
          <Tags values={p.handlingFlags.map((f) => HANDLING_FLAG_LABELS[f])} />
        </Detail>
        <Detail label="Reorder level">{p.reorderLevel ?? NOT_SET}</Detail>
        <Detail label="Safety stock">{p.safetyStock}</Detail>
        <Detail label="Created">
          <LocalDate iso={p.createdAt} />
        </Detail>
      </dl>
    </div>
  );
}

/**
 * The product drawer (spec 0014 AC-14), opened by `/inventory?sku=<id>`. An id out of the
 * caller's scope, of another org, missing or not a UUID all show "not available". "Edit"
 * shows for `catalog.manage`, never on an archived product.
 */
export function ProductDrawer({ canManage }: { canManage: boolean }) {
  const { value, close } = useDrawerParam(SKU_PARAM);
  const id = recordIdParam(value);
  const query = useQuery({
    queryKey: skuKeys.detail(id ?? ""),
    queryFn: () => api(`/api/v1/skus/${id}`, { schema: skuSchema }),
    enabled: id !== null,
  });
  const state = drawerStateOf(value, query);
  const product = state === "ready" ? (query.data ?? null) : null;
  return (
    <DetailDrawer
      open={state !== "closed"}
      onClose={close}
      // The one place the name shows, so a long one wraps here instead of being cut.
      title={
        product ? (
          <span className="block wrap-anywhere whitespace-normal">{product.name}</span>
        ) : (
          "Product"
        )
      }
      state={state === "closed" ? "loading" : state}
      error={query.error}
      onRetry={() => void query.refetch()}
      footer={
        canManage && product && product.status !== "archived" ? (
          <EditProductDialog key={product.id} product={product} />
        ) : null
      }
    >
      {product ? <ProductDetailBody product={product} /> : null}
    </DetailDrawer>
  );
}
