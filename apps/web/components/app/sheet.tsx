import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A white surface with a thin line and no shadow (spec 0011). `section` is a group
 * inside the frame; `narrow` and `wide` are the one card of a page outside the shell
 * (sign in, say). Never one inside another. Not shadcn's side panel "Sheet"; the drawer
 * is DetailDrawer.
 */
const sheetVariants = cva("w-full border border-sheet-line bg-card text-card-foreground", {
  variants: {
    size: {
      section: "rounded-control p-4",
      narrow: "mx-auto max-w-105 rounded-frame p-6 md:p-8",
      wide: "mx-auto max-w-220 rounded-frame p-6 md:p-8",
    },
  },
  defaultVariants: { size: "section" },
});

function Sheet({
  className,
  size,
  ...props
}: ComponentProps<"section"> & VariantProps<typeof sheetVariants>) {
  return (
    <section data-slot="sheet" className={cn(sheetVariants({ size }), className)} {...props} />
  );
}

/** The small grey eyebrow over a sheet title (the one place uppercase is used) and the title. */
function SheetTitle({ eyebrow, children }: { eyebrow?: ReactNode; children: ReactNode }) {
  return (
    <header className="mb-6 grid gap-1">
      {eyebrow ? (
        <p className="text-xs tracking-wide text-muted-foreground uppercase">{eyebrow}</p>
      ) : null}
      <h1 data-slot="sheet-title" className="text-xl font-semibold">
        {children}
      </h1>
    </header>
  );
}

export { Sheet, SheetTitle };
