import type { Metadata } from "next";
import type { CSSProperties } from "react";
import "./globals.css";

const fontVariablesStyle = {
  "--font-inter":
    '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
  "--font-jetbrains-mono":
    '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as CSSProperties;

export const metadata: Metadata = {
  title: "PharmaTree | Supply Chain Control Centre",
  description: "PharmaTree is a blockchain-powered pharmaceutical supply chain dashboard for medicine provenance, transfer approvals, and inventory control.",
  keywords: ["PharmaTree", "pharma blockchain", "medicine traceability", "supply chain", "inventory dashboard"],
  applicationName: "PharmaTree",
  metadataBase: new URL("http://localhost:3000"),
  openGraph: {
    title: "PharmaTree",
    description: "Blockchain-based pharmaceutical supply chain verification dashboard",
    type: "website",
  },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon.png", type: "image/png", sizes: "512x512" },
      { url: "/favicon.ico" },
    ],
    shortcut: "/favicon.ico",
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" style={fontVariablesStyle}>
      <body>
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        {children}
      </body>
    </html>
  );
}
