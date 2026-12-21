"use client";

import { useCallback, useState } from "react";

/**
 * Previous / Next over a cursor paged API list (CLAUDE.md: server side pages).
 * The buttons are off while a page loads, so one click moves exactly one page.
 */
export function useCursorPages() {
  const [cursor, setCursor] = useState<string | null>(null);
  const [history, setHistory] = useState<(string | null)[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loaded = useCallback((nextCursor: string | null) => {
    setNext(nextCursor);
    setLoading(false);
  }, []);
  const failed = useCallback(() => setLoading(false), []);

  return {
    /** The cursor of the page to show; null for the first page. */
    cursor,
    /** Call when a page arrived, with its `nextCursor`. Stable across renders. */
    loaded,
    /** Call when a page failed to load. Stable across renders. */
    failed,
    pager: {
      hasPrevious: history.length > 0 && !loading,
      hasNext: next !== null && !loading,
      onPrevious() {
        if (loading || history.length === 0) return;
        setLoading(true);
        setCursor(history.at(-1) ?? null);
        setHistory(history.slice(0, -1));
      },
      onNext() {
        if (loading || next === null) return;
        setLoading(true);
        setHistory([...history, cursor]);
        setCursor(next);
        setNext(null);
      },
    },
  };
}
