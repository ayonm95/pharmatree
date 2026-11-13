/**
 * Unified Environment Management for PharmaTree
 * Single Source of Truth for runtime environment detection across Server and Client.
 */

export type AppEnv = "production" | "staging" | "development" | "test";

function getEnvString(val: unknown): string {
  return typeof val === "string" ? val.trim().toLowerCase() : "";
}

/**
 * Resolves the application environment with strict deterministic precedence:
 * 1. Explicit variable override (NEXT_PUBLIC_APP_ENV or server APP_ENV)
 * 2. Vercel deployment environment (VERCEL_ENV: production -> production, preview -> staging, development -> development)
 * 3. Node environment (NODE_ENV: test -> test, production -> production, development -> development)
 * 4. Fallback: "development"
 */
export function resolveAppEnv(): AppEnv {
  const p = typeof process !== "undefined" ? process.env : undefined;
  const nextAppEnv = p ? getEnvString(p.NEXT_PUBLIC_APP_ENV) : "";
  const srvAppEnv = p ? getEnvString(p.APP_ENV) : "";
  const explicit = nextAppEnv || srvAppEnv;

  if (explicit === "production" || explicit === "staging" || explicit === "development" || explicit === "test") {
    return explicit as AppEnv;
  }

  const vercelEnv = p ? getEnvString(p.VERCEL_ENV) : "";
  if (vercelEnv === "production") return "production";
  if (vercelEnv === "preview") return "staging";
  if (vercelEnv === "development") return "development";

  const nodeEnv = p ? getEnvString(p.NODE_ENV) : "";
  if (nodeEnv === "test") return "test";
  if (nodeEnv === "production") return "production";
  if (nodeEnv === "development") return "development";

  return "development";
}

/**
 * Dynamic environment getter (resilient to runtime test environment overrides)
 */
export function getAppEnv(): AppEnv {
  return resolveAppEnv();
}

/**
 * Static constant for standard execution
 */
export const APP_ENV: AppEnv = resolveAppEnv();

/**
 * High-convenience boolean predicates
 */
export const isProduction: boolean = APP_ENV === "production";
export const isStaging: boolean = APP_ENV === "staging";
export const isDevelopment: boolean = APP_ENV === "development";
export const isTest: boolean = APP_ENV === "test";

/**
 * Live deployed networks where real cryptographic security, rate limiting,
 * relayer protection, and database durability rules must fail closed.
 */
export const isLive: boolean = isProduction || isStaging;
