import { useLayoutEffect } from "react";

let open = 0;

/** For a form that must not be lost to a read behind it: while it is on screen, `formIsOpen`. */
export function useOpenForm(): void {
  // A layout effect, so it counts before any query of the same form starts.
  useLayoutEffect(() => {
    open++;
    return () => {
      open--;
    };
  }, []);
}

/**
 * True while such a form is open. A list behind it asks this, and then a session that ended
 * fails its read in place (`keepsPage` in `api.ts`): opening sign in would throw the form away.
 */
export const formIsOpen = (): boolean => open > 0;
