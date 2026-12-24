import type { Metadata, Viewport } from "next";
import { Archivo } from "next/font/google";
import "./globals.css";

/* One family for everything; the width axis separates display from text. */
const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo", display: "swap" });

export const metadata: Metadata = {
  title: "PharmaTree: check and track medicine packs",
  description: "Check that a medicine pack is genuine and see its journey from maker to pharmacy. Every pack has its own code and a public blockchain record.",
  keywords: ["PharmaTree", "pharma blockchain", "medicine traceability", "supply chain", "inventory dashboard"],
  applicationName: "PharmaTree",
  metadataBase: new URL("http://localhost:3000"),
  openGraph: {
    title: "PharmaTree",
    description: "Check that a medicine pack is genuine and see its journey from maker to pharmacy.",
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

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#e8ecf4" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0e2b" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={archivo.variable}>
      <body>
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        {children}
      </body>
    </html>
  );
}
