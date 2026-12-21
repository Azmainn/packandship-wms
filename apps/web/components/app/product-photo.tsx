"use client";

import { ImageIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { cn } from "@/lib/utils";

const SIZE = { 40: "size-10", 64: "size-16" } as const;

/**
 * A product photo, 40 or 64 px. With no photo, or one that fails to load, it shows a
 * neutral tile with an image icon. Photos come from our own storage (signed URLs),
 * so a plain img is used rather than the Next image loader.
 */
function ProductPhoto({
  src,
  alt,
  size = 40,
  className,
}: {
  src: string | null;
  alt: string;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const box = cn("shrink-0 overflow-hidden rounded-control", SIZE[size], className);
  if (!src || failed === src) {
    return (
      <span
        data-slot="product-photo"
        // A decorative photo (empty alt) stays out of the accessibility tree.
        {...(alt ? { role: "img", "aria-label": alt } : { "aria-hidden": true })}
        className={cn(box, "flex items-center justify-center bg-secondary text-subtle")}
      >
        <ImageIcon aria-hidden className={size === 64 ? "size-6" : "size-4"} />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- signed storage URLs, not optimised
    <img
      data-slot="product-photo"
      src={src}
      alt={alt}
      // An image that failed before hydration fired its error with no handler yet,
      // so the mount checks for it too.
      ref={(img) => {
        if (img && img.complete && img.naturalWidth === 0) setFailed(src);
      }}
      onError={() => setFailed(src)}
      className={cn(box, "bg-secondary object-cover")}
    />
  );
}

export { ProductPhoto };
