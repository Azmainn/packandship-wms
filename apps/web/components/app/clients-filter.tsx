"use client";

import { CLIENT_STATUSES } from "@pns/domain/browser";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  type ClientFilter,
  SEARCH_MAX,
  SEARCH_PARAM,
  searchText,
  STATUS_PARAM,
  statusFilter,
} from "@/lib/clients";
import { CLIENT_STATUS_DISPLAY } from "@/lib/status";
import { FilterBar } from "./filter-bar";

/** How long typing rests before the search runs. */
const SEARCH_DELAY_MS = 250;
const ALL = "all";

/**
 * The clients list's search and status filter (spec 0015 AC-15), both kept in the URL, so a
 * link or a reload shows the same list. The search field follows the typing; the URL, and
 * with it the list, follows when the person pauses. The same way as the products search.
 */
export function useClientFilter() {
  const pathname = usePathname();
  const params = useSearchParams();
  const q = searchText(params.get(SEARCH_PARAM));
  const filter: ClientFilter = { q, status: statusFilter(params.get(STATUS_PARAM)) };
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

  /** Puts these params in the URL; null or empty takes one out. The rest stay. */
  function write(next: Record<string, string | null>) {
    const p = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(next)) {
      if (value) p.set(name, value);
      else p.delete(name);
    }
    const query = p.toString();
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  }
  function writeSearch(raw: string) {
    clearTimeout(timer.current);
    const next = searchText(raw);
    if (next === written) return;
    setWritten(next);
    write({ [SEARCH_PARAM]: next });
  }
  return {
    filter,
    text,
    type: (next: string) => {
      setText(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => writeSearch(next), SEARCH_DELAY_MS);
    },
    /** Now, without the pause: on leaving the field, so a row opens over the right list. */
    flush: () => writeSearch(text),
    pickStatus: (value: string) => write({ [STATUS_PARAM]: value === ALL ? null : value }),
    clear: () => {
      clearTimeout(timer.current);
      setText("");
      setWritten("");
      write({ [SEARCH_PARAM]: null, [STATUS_PARAM]: null });
    },
  };
}

/** The bar over the clients list. "All" leaves archived clients out, as the API does. */
export function ClientsFilterBar({ state }: { state: ReturnType<typeof useClientFilter> }) {
  return (
    <FilterBar
      className="px-4 py-3"
      filters={[
        {
          id: "q",
          label: "Search",
          primary: true,
          value: state.text,
          defaultValue: "",
          render: (id) => (
            <Input
              id={id}
              type="search"
              autoComplete="off"
              spellCheck={false}
              maxLength={SEARCH_MAX}
              placeholder="Name or code"
              className="w-72"
              value={state.text}
              onChange={(e) => state.type(e.target.value)}
              onBlur={state.flush}
            />
          ),
        },
        {
          id: "status",
          label: "Status",
          primary: true,
          value: state.filter.status ?? ALL,
          defaultValue: ALL,
          render: (id) => (
            <Select value={state.filter.status ?? ALL} onValueChange={state.pickStatus}>
              <SelectTrigger id={id}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All</SelectItem>
                {CLIENT_STATUSES.map((status) => (
                  <SelectItem key={status} value={status}>
                    {CLIENT_STATUS_DISPLAY[status].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ),
        },
      ]}
      onClearAll={state.clear}
    />
  );
}
