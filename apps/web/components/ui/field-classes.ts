/**
 * What every one line field shares (Input, the Select and Combobox triggers): the token
 * height, 8 px corners, the grey edge that reaches 3 to 1, 16 px text on a coarse
 * pointer, and the focus ring. Inside a FilterBar the fill goes quiet until the field is
 * in use; the FilterBar's own marker does that, so a page passes nothing (spec 0011
 * AC-8).
 */
export const fieldClass =
  "h-(--control-h) w-full min-w-0 rounded-control border border-input bg-card px-3 text-sm text-foreground transition-colors pointer-coarse:text-base in-data-[slot=filter-bar]:bg-secondary in-data-[slot=filter-bar]:focus:bg-card in-data-[slot=filter-bar]:data-[state=open]:bg-card focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive-text";
