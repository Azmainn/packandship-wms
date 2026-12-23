import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * tailwind-merge does not read globals.css, so it learns our own scale names here;
 * otherwise `text-md` would be taken for a colour and dropped next to
 * `text-foreground`.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["xs", "sm", "md", "base", "xl", "2xl"],
      radius: ["frame", "control", "row", "box"],
      shadow: ["raised", "control"],
    },
  },
});

/** Joins class names and lets the later Tailwind class win a conflict (shadcn's `cn`). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
