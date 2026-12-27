"use client";

import { PlusIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { api, messageOf } from "@/lib/api";
import { DESCRIPTION_MAX, type OrderProduct, pickerChoices } from "@/lib/orders";
import { SEARCH_MAX, searchText, skuKeys, skuListSchema, skusUrl } from "@/lib/skus";
import { ProductPhoto } from "./product-photo";

/** How long typing rests before the product search runs. */
const SEARCH_DELAY_MS = 250;
const NONE: ReadonlySet<string> = new Set();

/**
 * The product search of one client's catalog and its results. Used by the New order form, by
 * the match of a typed line (spec 0019) and by the Product filter of the queue (spec 0020).
 */
export function ProductPicker({
  clientId,
  taken = NONE,
  onPick,
  onDescribe,
  offersTaken = false,
  noResult,
  initialText = "",
  onText,
  autoFocus,
}: {
  clientId: string;
  /** The products already on the order. */
  taken?: ReadonlySet<string>;
  onPick: (product: OrderProduct) => void;
  /** Offers the typed text itself last, for something the catalog does not hold. */
  onDescribe?: (text: string) => void;
  /** Shows a product of `taken` in the results, marked and not to be picked; else it is left out. */
  offersTaken?: boolean;
  /** Said besides, when a search finds nothing. */
  noResult?: string;
  initialText?: string;
  onText?: (text: string) => void;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState(initialText);
  const [q, setQ] = useState(searchText(initialText));
  const typed = searchText(text);
  const description = text.trim();
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const filter = { q, clientId };
  const found = useQuery({
    // The Products page's first page of the same search, so both share one answer.
    queryKey: [...skuKeys.list(filter), null],
    queryFn: () => api(skusUrl(null, filter), { schema: skuListSchema }),
  });
  // Never the results of an earlier text: Enter right after typing would pick a wrong product.
  const ready = q === typed && !found.isPending;
  const choices = pickerChoices({
    found: ready ? (found.data?.items ?? []) : [],
    onOrder: offersTaken ? NONE : taken,
    more: Boolean(found.data?.nextCursor),
    text,
  });
  const { products } = choices;
  // An answer from before, shown while it is asked again, may lack a product added since.
  const settled = ready && !found.isFetching;
  const unanswered = !ready || (products.length === 0 && !settled);
  const note = unanswered ? "Searching…" : found.isError ? messageOf(found.error) : choices.note;
  const nothing = !unanswered && !found.isError && products.length === 0;
  return (
    <Command shouldFilter={false}>
      <CommandInput
        aria-label="Search products"
        placeholder="SKU, name or barcode…"
        // A description may be longer than a search, which reads the first part.
        maxLength={onDescribe ? DESCRIPTION_MAX : SEARCH_MAX}
        value={text}
        {...(autoFocus ? { autoFocus } : {})}
        onValueChange={(next) => {
          setText(next);
          onText?.(next);
        }}
      />
      <CommandList aria-busy={!settled}>
        <CommandGroup>
          {products.map((p) => (
            <CommandItem
              key={p.id}
              value={p.id}
              disabled={taken.has(p.id)}
              onSelect={() => onPick(p)}
            >
              <ProductPhoto src={p.imageUrl} alt="" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{p.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{p.sku}</span>
                {taken.has(p.id) ? (
                  <span className="block text-xs">Already on this order</span>
                ) : null}
              </span>
            </CommandItem>
          ))}
          {/* Only once the search has answered, and never when it failed: Enter right after
              typing, or a scan, must not describe a product that is in the catalog after all. */}
          {onDescribe && settled && !found.isError && choices.describe ? (
            <CommandItem
              // A new item for each text, so one from before never stays the chosen one.
              key={`text:${description}`}
              value={`text:${description}`}
              onSelect={() => onDescribe(description)}
            >
              <PlusIcon aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 wrap-anywhere">
                  Use “{description}” as a description
                </span>
                <span className="block text-xs text-muted-foreground">
                  Describe the product. No customer details.
                </span>
              </span>
            </CommandItem>
          ) : null}
        </CommandGroup>
      </CommandList>
      {note ? (
        <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
          {note}
          {nothing && noResult && typed !== "" ? ` ${noResult}` : null}
        </p>
      ) : null}
    </Command>
  );
}
