import type { ReactNode } from "react";
import { Toaster } from "sonner";
import "./globals.css";

export const metadata = { title: "Pack and Ship" };

// Plain invoice style shell. The design system and full nav arrive with feature 9.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Toaster position="bottom-right" />
      </body>
    </html>
  );
}
