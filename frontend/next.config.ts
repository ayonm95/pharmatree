import type { NextConfig } from "next";
import path from "path";
import { PUBLIC_SEPOLIA_RPCS } from "./src/lib/rpcEndpoints";

const isDev = process.env.NODE_ENV === "development";

/** Origins the browser may contact: the RPC endpoints, plus a local node when testing against one. */
function rpcOrigins(): string {
  const urls = [process.env.NEXT_PUBLIC_RPC_URL?.trim(), ...PUBLIC_SEPOLIA_RPCS].filter(
    (url): url is string => Boolean(url && URL.canParse(url))
  );
  const origins = urls.map((url) => new URL(url).origin).filter((origin) => origin.startsWith("https://"));
  // A local Hardhat node is plain http; allow it only when testing against one.
  if (process.env.NEXT_PUBLIC_CHAIN_ID === "31337") origins.push("http://127.0.0.1:8545");
  return Array.from(new Set(origins)).join(" ");
}

const nextConfig: NextConfig = {
  ...(process.env.VERCEL ? {} : { output: "standalone" }),
  experimental: {
    agentUpgrade: "security",
  },
  turbopack: {
    root: path.resolve(__dirname, ".."),
  },
  async redirects() {
    return ["/pack", "/ship", "/receive"].map((source) => ({ source, destination: "/transfers", permanent: false }));
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), geolocation=(self), microphone=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "X-XSS-Protection",
            value: "1; mode=block",
          },
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              // Next.js needs inline scripts on prerendered pages, and eval only in development.
              `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: blob:",
              "font-src 'self' data:",
              `connect-src 'self' ${rpcOrigins()}`,
              "object-src 'none'",
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join("; "),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
