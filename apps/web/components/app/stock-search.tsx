"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { SEARCH_MAX, SEARCH_PARAM, searchText } from "@/lib/skus";
import { FilterBar } from "./filter-bar";

/** How long typing rests before the search runs. */
const SEARCH_DELAY_MS = 250;

/**
 * The search text of a stock page, kept in the URL (`?q=`), so a link or a reload shows the
 * same list. The field follows the person's typing; the URL, and with it the list, follows
 * when they pause. The same rules as the Products list (`products-panel.tsx`).
 */
export function useStockSearch() {
  const pathname = usePathname();
  const params = useSearchParams();
  const q = searchText(params.get(SEARCH_PARAM));
  const [text, setText] = useState(q);
  // The value this field last wrote. A URL that changes to anything else was changed from
  // outside (Back, a link), and then the field follows it; its own value arriving late must
  // not undo what was typed since.
  const [written, setWritten] = useState(q);
  const [seen, setSeen] = useState(q);
  if (q !== seen) {
    setSeen(q);
    if (q !== written) {
      setWritten(q);
      setText(q);
    }
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function write(raw: string) {
    clearTimeout(timer.current);
    const next = searchText(raw);
    if (next === written) return;
    setWritten(next);
    const p = new URLSearchParams(window.location.search);
    if (next) p.set(SEARCH_PARAM, next);
    else p.delete(SEARCH_PARAM);
    const query = p.toString();
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  }
  return {
    q,
    text,
    change: (next: string) => {
      setText(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => write(next), SEARCH_DELAY_MS);
    },
    /** Now, without the pause: on leaving the field. */
    flush: () => write(text),
    clear: () => {
      setText("");
      write("");
    },
  };
}

/** The search field of a stock page, in the filter bar. */
export function StockSearch({ search }: { search: ReturnType<typeof useStockSearch> }) {
  return (
    <FilterBar
      className="px-4 py-3"
      filters={[
        {
          id: "q",
          label: "Search",
          primary: true,
          value: search.text,
          defaultValue: "",
          render: (id) => (
            <Input
              id={id}
              type="search"
              autoComplete="off"
              spellCheck={false}
              maxLength={SEARCH_MAX}
              placeholder="SKU, name or barcode"
              className="w-72"
              value={search.text}
              onChange={(e) => search.change(e.target.value)}
              onBlur={search.flush}
            />
          ),
        },
      ]}
      onClearAll={search.clear}
    />
  );
}
