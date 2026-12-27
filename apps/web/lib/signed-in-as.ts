import { z } from "zod";

/**
 * A page belongs to the person it was drawn for. All tabs of a browser share one session, so
 * when someone else signs in in another tab, on a shared warehouse computer, this page still
 * holds the first person's data and typed text, and whatever it sends runs as the second one.
 * So the page says with every call whom it was drawn for, the server refuses it for anyone else
 * (`session.guard.ts`), and then the page starts afresh. No React in here: `api.ts` uses it.
 */

/** The header; the API reads the same name. */
export const SIGNED_IN_AS = "x-signed-in-as";
/** The code of that refusal. */
export const SIGNED_IN_AS_ANOTHER = "SIGNED_IN_AS_ANOTHER";

/** Where `SignedInAs` writes the id. In the page itself, so it is always the page's own. */
const ATTRIBUTE = "data-signed-in-as";
const MARKED = `[${ATTRIBUTE}]`; // token-exempt: selector, not a class
export const signedInAsMark = (id: string) => ({ [ATTRIBUTE]: id });

/** The person this page was drawn for; null on the server and on a page that is nobody's. */
export const drawnFor = (): string | null =>
  typeof document === "undefined" || typeof document.querySelector !== "function"
    ? null
    : (document.querySelector(MARKED)?.getAttribute(ATTRIBUTE) ?? null);

const whoSchema = z.object({ id: z.string() });

/**
 * Who the session belongs to now, as the server says: an id, nobody, or not known (no
 * connection, a fault). Sends no header of ours, so it always gets an answer. Not through
 * `api()`: an ended session must leave the page as it is here.
 */
async function whoIsSignedIn(): Promise<{ id: string } | "nobody" | "unknown"> {
  try {
    const res = await fetch("/api/v1/me", {
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401) return "nobody";
    const who = whoSchema.safeParse(await res.json());
    return res.ok && who.success ? who.data : "unknown";
  } catch {
    return "unknown";
  }
}

/** The page has started to leave: whatever is still on its way here says nothing any more. */
let leaving = false;

const REASON = "pns_someone_else";

/**
 * Loads the page anew for the person who is signed in now. Everything in memory goes, on
 * purpose, and so does the rest of the address: a search or an open record was the other's.
 */
export function startAfresh(): void {
  if (leaving) return;
  leaving = true;
  try {
    window.sessionStorage.setItem(REASON, "1");
  } catch {
    // No storage: the page loads again without saying why.
  }
  window.location.replace(window.location.pathname);
}

/** Whether this load is such a fresh start. True once. */
export function wasStartedAfresh(): boolean {
  try {
    const said = window.sessionStorage.getItem(REASON) !== null;
    window.sessionStorage.removeItem(REASON);
    return said;
  } catch {
    return false;
  }
}

/**
 * Asks who is signed in, and starts afresh when it is someone else. "unknown" when nobody
 * could tell: a caller that would act on the session must not.
 */
export async function checkPerson(): Promise<"same" | "leaving" | "unknown"> {
  const mine = drawnFor();
  if (mine === null) return "same";
  const now = await whoIsSignedIn();
  // Leaving ends the question that was on its way, so this comes before its answer.
  if (leaving) return "leaving";
  if (now === "unknown") return "unknown";
  if (now === "nobody" || now.id === mine) return "same";
  startAfresh();
  return "leaving";
}
