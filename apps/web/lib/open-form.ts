/**
 * How many forms with typed text are on screen (`useOpenForm`). `api()` asks: when a session
 * has ended, a read opens sign in, and with a form open that would throw away what was typed.
 * No React in here, because server components import `api.ts` too.
 */
let open = 0;

export const formIsOpen = (): boolean => open > 0;

/** Counts one form as open. Returns what closes it again. */
export function openForm(): () => void {
  open++;
  return () => {
    open--;
  };
}
