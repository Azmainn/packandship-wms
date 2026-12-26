import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef } from "react";
import { isSignedOut } from "./api";
import { formIsOpen, openForm } from "./open-form";

/**
 * For every form a person types in. While it is open, no read of the page leaves for sign in:
 * one that finds the session ended fails in place. Once it closes, those reads are asked
 * again, so the page does not sit on a session that is gone. `quiet` is asked as it closes:
 * true skips that, for a warning about this form that sign in would wipe away.
 */
export function useOpenForm(isOpen = true, quiet: () => boolean = () => false): void {
  const queryClient = useQueryClient();
  const isQuiet = useRef(quiet);
  useEffect(() => {
    isQuiet.current = quiet;
  });
  // A layout effect, so it counts before any query of the same form starts.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const close = openForm();
    return () => {
      close();
      if (isQuiet.current()) return;
      const askAgain = async () => {
        // One that started behind the form may still be on its way, to fail in place too.
        const behind = queryClient.getQueryCache().findAll({ type: "active" });
        await Promise.allSettled(behind.map((query) => query.promise ?? Promise.resolve()));
        if (formIsOpen()) return;
        await queryClient.refetchQueries({
          type: "active",
          predicate: (query) => isSignedOut(query.state.error),
        });
      };
      // Later, so the queries of a page that goes away with its form are no longer active.
      setTimeout(() => void askAgain());
    };
  }, [isOpen, queryClient]);
}
