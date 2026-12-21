import type { Metadata } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Providers } from "./providers";
import "./globals.css";

// Inter variable, served from our own origin (AC-2): next/font copies the file into
// the build, so no page asks another origin for a font.
const inter = localFont({
  src: "../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = { title: "Pack&Ship" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // next-themes sets the theme class on <html> before paint, so React sees a
    // different class on hydration; that one attribute is expected.
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <body className="min-h-dvh bg-background font-sans text-sm text-foreground antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
