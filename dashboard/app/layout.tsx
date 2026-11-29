import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "BrowseWalker dashboard", description: "Live run, policy verdicts, cost and kill switch" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
