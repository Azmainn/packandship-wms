import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * Forms that must not be lost to a read inside or behind them. When a session has ended, a
 * read opens sign in, which would throw away what was typed; while such a form is open the
 * read fails in place instead (`keepsPage` in `api.ts`). A form calls `useOpenForm`; the list
 * behind it passes `staysForForm()` to its reads and reads again with `useFormClosed`.
 */
let open = 0;
const onClosed = new Set<() => void>();

export const formIsOpen = (): boolean => open > 0;

/**
 * Marks the calling form as open while it is on screen. `quiet` is asked as it closes: true
 * when a warning about it is still showing, which a trip to sign in would wipe away.
 */
export function useOpenForm(quiet: () => boolean = () => false): void {
  const isQuiet = useRef(quiet);
  useEffect(() => {
    isQuiet.current = quiet;
  });
  // A layout effect, so it counts before any query of the same form starts.
  useLayoutEffect(() => {
    open++;
    return () => {
      open--;
      if (isQuiet.current()) return;
      // Later, so a page that goes away together with its form is no longer listening.
      setTimeout(() => {
        if (open === 0) onClosed.forEach((read) => read());
      });
    };
  }, []);
}

/** For a read that starts now: true when a form was open then, or is when the answer comes. */
export function staysForForm(): () => boolean {
  const wasOpen = formIsOpen();
  return () => wasOpen || formIsOpen();
}

/** Reads a list again once the form over it has closed, when a read behind it had failed. */
export function useFormClosed(list: { error: unknown; onRetry: () => void }): void {
  const latest = useRef(list);
  useEffect(() => {
    latest.current = list;
  });
  useEffect(() => {
    const read = () => {
      if (latest.current.error) latest.current.onRetry();
    };
    onClosed.add(read);
    return () => {
      onClosed.delete(read);
    };
  }, []);
}
