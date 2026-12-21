import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The white surface on the grey ground (spec 0008 amendment 2): 4 px corners, no
 * border and one soft neutral shadow in light; a thin line and no shadow in dark.
 * Not shadcn's side panel "Sheet"; the drawer is DetailDrawer.
 */
const sheetVariants = cva(
  "rounded-sheet border border-sheet-line bg-card text-card-foreground shadow-raised",
  {
    variants: {
      size: {
        page: "w-full p-6 md:p-8",
        narrow: "mx-auto w-full max-w-105 p-6 md:p-8",
      },
    },
    defaultVariants: { size: "page" },
  },
);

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

export { Sheet, SheetTitle, sheetVariants };
