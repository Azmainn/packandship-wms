/**
 * The pill tab styles. In a file of their own, without "use client": a server component
 * (TabLinks) that imports a value from a client file gets a reference, not the string.
 */
export const tabListClass = "inline-flex w-fit max-w-full flex-wrap items-center gap-1";
export const tabClass =
  "inline-flex h-(--control-sm-h) cursor-pointer items-center justify-center gap-2 rounded-full border border-sheet-line px-3 text-xs whitespace-nowrap text-muted-foreground no-underline transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0";
export const tabActiveClass = "border-transparent bg-nav-active font-medium text-foreground";
