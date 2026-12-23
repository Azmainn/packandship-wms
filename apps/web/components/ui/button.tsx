"use client";

import { CircleNotchIcon } from "@phosphor-icons/react/ssr";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Button (shadcn/ui source, restyled). Always a pill. One primary per screen; secondary
 * has a hairline edge and no border; danger is for destructive actions. The primary's
 * shade, edges and press live in globals.css, on `data-variant="primary"` (spec 0011
 * AC-21); no other button may copy them.
 */
const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer items-center no-underline justify-center gap-2 rounded-full text-sm font-medium whitespace-nowrap transition-colors select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground",
        secondary: "bg-card text-foreground shadow-control hover:bg-accent",
        ghost: "text-foreground hover:bg-accent",
        // Hover darkens (a filter, not opacity), so white text stays above 4.5 to 1.
        danger: "bg-destructive text-primary-foreground hover:brightness-90",
      },
      size: {
        default: "h-(--control-h) px-3",
        sm: "h-(--control-sm-h) px-3 text-xs",
        icon: "size-(--control-h)",
      },
    },
    defaultVariants: { variant: "secondary", size: "default" },
  },
);

type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    /** Render the child element (a link, say) with button styling. */
    asChild?: boolean;
    /**
     * Shows a spinner, keeps the width, and refuses clicks. It stays focusable
     * (`aria-disabled`, not `disabled`), so keyboard and screen reader users keep their
     * place while the work runs and when an error comes back.
     */
    loading?: boolean;
  };

function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  disabled,
  type,
  onClick,
  children,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  const inert = loading || (asChild && disabled);
  return (
    <Comp
      className={cn(buttonVariants({ variant, size }), className)}
      // A Button only submits a form when it says so.
      type={asChild ? undefined : (type ?? "button")}
      disabled={asChild || loading ? undefined : disabled}
      aria-disabled={inert || undefined}
      aria-busy={loading || undefined}
      onClick={(e) => {
        if (inert) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      {...props}
      // Last, because a dialog's trigger passes its own data-slot, and globals.css finds the
      // main button by these two.
      data-slot="button"
      data-variant={variant ?? "secondary"}
    >
      {loading && !asChild ? (
        <>
          {/* Hidden by opacity, not visibility, so the label stays the accessible name. */}
          <span className="inline-flex items-center gap-2 opacity-0">{children}</span>
          <span className="absolute inset-0 inline-flex items-center justify-center">
            <CircleNotchIcon weight="light" className="animate-spin" aria-hidden />
          </span>
        </>
      ) : (
        children
      )}
    </Comp>
  );
}

export { Button };
