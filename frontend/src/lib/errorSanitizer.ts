import { getAppEnv } from "./env";

/**
 * Redacts sensitive credentials, URLs, connection strings, keys, and server paths from error strings.
 * In production mode, always returns a clean fallback to prevent any possibility of information disclosure.
 */
export function sanitizeErrorMessage(
  err: any,
  fallback = "An internal processing error occurred. Please retry momentarily."
): string {
  const isProd =
    getAppEnv() === "production" ||
    (typeof process !== "undefined" &&
      (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production"));

  if (isProd) {
    return fallback;
  }

  const raw = err?.reason || err?.message || fallback;
  if (typeof raw !== "string") return fallback;

  return raw
    .replace(/https?:\/\/[^\s/$.?#].[^\s]*/gi, "[REDACTED_URL]")
    .replace(/postgres:\/\/[^\s]+/gi, "[REDACTED_DB_URI]")
    .replace(/0x[a-fA-F0-9]{64}/g, "[REDACTED_HEX_KEY]")
    .replace(/\/(Users|home|root)\/[^:\n]+(:\d+)?/gi, "[REDACTED_PATH]");
}
