import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { fieldClass } from "./field-classes";

/** A text field of several lines, which grows with its text. Always inside a Field with a label. */
function Textarea({ className, rows = 3, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      rows={rows}
      data-slot="textarea"
      className={cn(
        fieldClass,
        "field-sizing-content h-auto max-h-60 min-h-20 resize-y py-2 placeholder:text-subtle",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
