"use client";

import {
  CheckCircleIcon,
  CircleNotchIcon,
  InfoIcon,
  WarningCircleIcon,
  WarningIcon,
} from "@phosphor-icons/react";
import { useTheme } from "next-themes";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/**
 * The one Toaster (shadcn/ui source, restyled): bottom right, token colours from
 * globals.css, Phosphor icons by type, and it follows the theme. Never used to
 * confirm a money or destructive change; that is a dialog.
 */
function Toaster(props: ToasterProps) {
  const { theme } = useTheme();
  const toasterTheme: NonNullable<ToasterProps["theme"]> =
    theme === "dark" || theme === "system" ? theme : "light";
  return (
    <Sonner
      theme={toasterTheme}
      position="bottom-right"
      className="toaster group"
      icons={{
        success: <CheckCircleIcon weight="light" className="size-5 text-tone-green" />,
        info: <InfoIcon weight="light" className="size-5 text-subtle" />,
        warning: <WarningIcon weight="light" className="size-5 text-tone-amber" />,
        error: <WarningCircleIcon weight="light" className="size-5 text-destructive-text" />,
        loading: <CircleNotchIcon weight="light" className="size-5 animate-spin text-subtle" />,
      }}
      {...props}
    />
  );
}

export { Toaster };
