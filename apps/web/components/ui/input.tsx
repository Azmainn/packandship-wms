import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { fieldClass } from "./field-classes";

/** Text input (shadcn/ui source, restyled). Always used inside a Field with a visible label. */
function Input({ className, type, ...props }: ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(fieldClass, "placeholder:text-subtle", className)}
      {...props}
    />
  );
}

export { Input };
