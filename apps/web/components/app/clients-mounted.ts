import { useEffect, useRef } from "react";

/**
 * False once the component has left the page. An answer that arrives after that must not
 * open a drawer, change the address or set a form's errors; it shows as a toast instead.
 */
export function useMounted() {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
