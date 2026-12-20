import type { ReactNode } from "react";

export const metadata = { title: "Pack and Ship" };

// Placeholder shell. The invoice-style design system and nav arrive with feature 9.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          background: "#f4f4f4",
          fontFamily: "Inter, system-ui, sans-serif",
          color: "#111",
        }}
      >
        {children}
      </body>
    </html>
  );
}
