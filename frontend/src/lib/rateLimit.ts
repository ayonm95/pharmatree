import { NextRequest } from "next/server";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { checkAndIncrementVendorQuotaDb, refundVendorQuotaDb } from "./db";

interface RateLimitRecord {
  timestamps: number[];
}

// In-memory sliding-window store
const rateLimitStore = new Map<string, RateLimitRecord>();

// Periodic garbage collection every 2 minutes
const CLEANUP_INTERVAL_MS = 2 * 60 * 1000;
let lastCleanup = Date.now();

function purgeExpiredRecords(now: number, maxWindowMs: number) {
  if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = now;

  for (const [key, record] of rateLimitStore.entries()) {
    record.timestamps = record.timestamps.filter((ts) => now - ts < maxWindowMs);
    if (record.timestamps.length === 0) {
      rateLimitStore.delete(key);
    }
  }
}

export interface RateLimitOptions {
  limit?: number;        // Max requests in window
  windowMs?: number;     // Window size in ms (default: 60s)
  prefix?: string;       // Route or category prefix
  customKey?: string;    // Custom key (e.g. tenant ID) instead of client IP
  failClosed?: boolean;  // Enforce fail-closed on Redis error or missing Upstash in production
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  reset: number;         // Unix timestamp in seconds when oldest request expires
  retryAfter: number;    // Seconds to wait before retry
  redisError?: boolean;  // True if failure was caused by Redis unavailability
}

/**
 * Normalizes an IP address. IPv4 addresses are returned trimmed with ports stripped.
 * IPv6 addresses are bucketed into their /64 network CIDR prefix to prevent
 * attackers rotating through 2^64 host addresses within the same subnet to bypass rate limits.
 */
export function normalizeIp(rawIp: string): string {
  if (!rawIp || typeof rawIp !== "string") return "127.0.0.1";
  let ip = rawIp.trim();
  if (!ip) return "127.0.0.1";

  // Check IPv4-mapped IPv6, e.g. ::ffff:198.51.100.55
  if (ip.toLowerCase().startsWith("::ffff:")) {
    ip = ip.slice(7);
  }

  // Strip enclosing brackets and trailing port from IPv6, e.g. [2001:db8::1]:8080
  if (ip.startsWith("[")) {
    ip = ip.replace(/^\[(.*?)\](:\d+)?$/, "$1");
  }

  // Check IPv4 (with optional port, e.g. 198.51.100.55:44321)
  const ipv4WithPortMatch = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d+)?$/);
  if (ipv4WithPortMatch) {
    const octets = [
      Number(ipv4WithPortMatch[1]),
      Number(ipv4WithPortMatch[2]),
      Number(ipv4WithPortMatch[3]),
      Number(ipv4WithPortMatch[4]),
    ];
    const allValid = octets.every((o) => o >= 0 && o <= 255);
    if (!allValid) {
      return "127.0.0.1";
    }
    return `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}`;
  }

  // If it doesn't contain colon, it's not IPv6 either
  if (!ip.includes(":")) {
    return "127.0.0.1";
  }

  // IPv6 validation & bucketing to /64
  const cleanIp = ip;
  // Check if valid hex/colons
  if (!/^[0-9a-fA-F:]+$/.test(cleanIp)) {
    return "127.0.0.1";
  }

  const parts = cleanIp.split("::");
  if (parts.length > 2) {
    return "127.0.0.1";
  }

  let segments: string[] = [];
  if (parts.length === 1) {
    segments = cleanIp.split(":");
    if (segments.length !== 8) {
      return "127.0.0.1";
    }
  } else {
    const left = parts[0] ? parts[0].split(":") : [];
    const right = parts[1] ? parts[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return "127.0.0.1";
    const middle = Array(missing).fill("0");
    segments = [...left, ...middle, ...right];
  }

  // Verify all segments are valid 1-4 hex characters
  for (const seg of segments) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(seg)) {
      return "127.0.0.1";
    }
  }

  const prefix64 = segments
    .slice(0, 4)
    .map((s) => s.padStart(4, "0").toLowerCase())
    .join(":");
  return `${prefix64}::/64`;
}

/**
 * Extracts a resilient client IP from standard Next.js and edge platform headers.
 * When TRUSTED_PROXY is configured, reads strictly that header to prevent header spoofing.
 * Otherwise, uses attested platform header fallback order.
 * All IPv6 addresses are bucketed into /64 network prefixes.
 */
export function getClientIp(req: NextRequest): string {
  const trustedProxy = process.env.TRUSTED_PROXY?.toLowerCase().trim();
  let rawIp: string | null = null;

  if (trustedProxy === "vercel" || trustedProxy === "x-vercel-forwarded-for") {
    // Strictly read x-vercel-forwarded-for only; no fallback chain across headers
    rawIp = req.headers.get("x-vercel-forwarded-for");
  } else if (trustedProxy === "cloudflare" || trustedProxy === "cf-connecting-ip") {
    // Strictly read cf-connecting-ip only; no fallback chain across headers
    rawIp = req.headers.get("cf-connecting-ip");
  } else if (trustedProxy === "disabled") {
    // Disabled trusted proxy: bucket into a single shared bucket to prevent header spoofing
    return "127.0.0.1";
  } else if (trustedProxy === "nginx" || trustedProxy === "x-real-ip") {
    rawIp = req.headers.get("x-real-ip");
  } else if (trustedProxy === "standard" || trustedProxy === "x-forwarded-for") {
    rawIp = req.headers.get("x-forwarded-for");
  } else if (process.env.NODE_ENV === "production") {
    // In production without explicit TRUSTED_PROXY:
    // If hosted on Vercel, read x-vercel-forwarded-for without fallback; otherwise disabled shared bucket
    if (process.env.VERCEL) {
      rawIp = req.headers.get("x-vercel-forwarded-for");
    } else {
      return "127.0.0.1";
    }
  } else {
    // Development/test fallback when TRUSTED_PROXY is unset:
    // Attested platform header fallback order
    rawIp =
      req.headers.get("x-vercel-forwarded-for") ||
      req.headers.get("cf-connecting-ip") ||
      req.headers.get("x-real-ip") ||
      req.headers.get("x-forwarded-for");
  }

  const firstToken = rawIp ? rawIp.split(",")[0].trim() : "";
  const selected = firstToken || "127.0.0.1";
  return normalizeIp(selected);
}

// Upstash limiter cache
const upstashRatelimitMap = new Map<string, any>();

export function isUpstashConfigured(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

// Startup guard — logged once per cold start
if (process.env.VERCEL_ENV === "production" && !isUpstashConfigured()) {
  console.error(
    "[STARTUP] CRITICAL: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN not set in production. " +
    "/pos/sell is fail-closed until Upstash is configured."
  );
}

export function isRateLimitingEnforced(): boolean {
  if (process.env.VERCEL_ENV === "production") return true;
  return process.env.DEMO_SANDBOX_ENABLED !== "true" && process.env.VERCEL_ENV !== "preview";
}

// Testing helpers
let mockRedisErrorSimulated = false;

export function simulateRedisError(simulate: boolean): void {
  mockRedisErrorSimulated = simulate;
}

export function resetRateLimitStore(): void {
  rateLimitStore.clear();
  upstashRatelimitMap.clear();
}

/**
 * Evaluates rate limit using Upstash Redis (if configured) with fail-closed / fail-open semantics,
 * or falls back to in-memory sliding-window rate limiting.
 */
export async function checkRateLimitAsync(
  req: NextRequest,
  options: RateLimitOptions = {}
): Promise<RateLimitResult> {
  const limit = options.limit ?? 60;
  const windowMs = options.windowMs ?? 60 * 1000;
  const prefix = options.prefix ?? "api";
  const identifier = options.customKey ?? getClientIp(req);
  const failClosed = options.failClosed ?? false;

  const upstashActive = isUpstashConfigured();

  // In production without Upstash credentials, fail closed for protected/sponsored routes
  // (unless demo sandbox is enabled in preview, where third-party transactions are simulated without gas loss)
  const isProdEnvironment =
    process.env.VERCEL_ENV === "production" ||
    (process.env.NODE_ENV === "production" && process.env.VERCEL_ENV !== "preview");

  const allowDemoSimulation =
    process.env.VERCEL_ENV !== "production" &&
    process.env.DEMO_SANDBOX_ENABLED === "true";

  if (
    isProdEnvironment &&
    !upstashActive &&
    !mockRedisErrorSimulated &&
    (prefix.startsWith("pos-sell") || failClosed) &&
    !allowDemoSimulation
  ) {
    return {
      allowed: false,
      limit,
      remaining: 0,
      reset: Math.ceil(Date.now() / 1000) + 60,
      retryAfter: 60,
      redisError: true,
    };
  }

  if (upstashActive || mockRedisErrorSimulated) {
    try {
      if (mockRedisErrorSimulated) {
        throw new Error("Simulated Upstash Redis connection failure");
      }

      const limiterKey = `${prefix}:${limit}:${windowMs}`;
      let limiter = upstashRatelimitMap.get(limiterKey);
      if (!limiter) {
        const redis = Redis.fromEnv();
        const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
        limiter = new Ratelimit({
          redis,
          limiter: Ratelimit.slidingWindow(limit, `${windowSeconds} s` as any),
          prefix: `pharma:${prefix}`,
        });
        upstashRatelimitMap.set(limiterKey, limiter);
      }

      const res = await limiter.limit(identifier);

      // Anti-Fail-Open Trap: A timeout must NOT be treated as allowed when failClosed or on protected routes
      if ((res as any).reason === "timeout" && (process.env.NODE_ENV === "production" || failClosed || prefix.startsWith("pos-sell"))) {
        return {
          allowed: false,
          limit,
          remaining: 0,
          reset: Math.ceil(Date.now() / 1000) + 60,
          retryAfter: 60,
          redisError: true,
        };
      }

      const resetSeconds = Math.ceil(res.reset / 1000);
      const retryAfter = Math.max(1, Math.ceil((res.reset - Date.now()) / 1000));

      return {
        allowed: res.success,
        limit,
        remaining: res.remaining,
        reset: resetSeconds,
        retryAfter: res.success ? 0 : retryAfter,
      };
    } catch (err) {
      console.warn(`[RateLimit] Upstash error on ${prefix}:`, err);
      // In production or failClosed routes (like /sell), return fail-closed with redisError: true
      if (process.env.NODE_ENV === "production" || failClosed || prefix.startsWith("pos-sell")) {
        return {
          allowed: false,
          limit,
          remaining: 0,
          reset: Math.ceil(Date.now() / 1000) + 60,
          retryAfter: 60,
          redisError: true,
        };
      }
      // Non-production fallback to in-memory store
      return checkRateLimit(req, options);
    }
  }

  // Non-production fallback to in-memory sliding window
  return checkRateLimit(req, options);
}

/**
 * Synchronous in-memory sliding-window rate limit evaluator
 */
export function checkRateLimit(
  req: NextRequest,
  options: RateLimitOptions = {}
): RateLimitResult {
  const limit = options.limit ?? 60;
  const windowMs = options.windowMs ?? 60 * 1000;
  const prefix = options.prefix ?? "api";
  const identifier = options.customKey ?? getClientIp(req);

  const key = `${prefix}:${identifier}`;
  const now = Date.now();

  purgeExpiredRecords(now, windowMs);

  let record = rateLimitStore.get(key);
  if (!record) {
    record = { timestamps: [] };
    rateLimitStore.set(key, record);
  }

  // Filter timestamps outside current rolling window
  record.timestamps = record.timestamps.filter((ts) => now - ts < windowMs);

  const resetTimeMs = record.timestamps.length > 0
    ? record.timestamps[0] + windowMs
    : now + windowMs;
  const resetSeconds = Math.ceil(resetTimeMs / 1000);
  const retryAfter = Math.max(1, Math.ceil((resetTimeMs - now) / 1000));

  if (record.timestamps.length >= limit) {
    return {
      allowed: false,
      limit,
      remaining: 0,
      reset: resetSeconds,
      retryAfter,
    };
  }

  // Record this request
  record.timestamps.push(now);

  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - record.timestamps.length),
    reset: resetSeconds,
    retryAfter: 0,
  };
}

/**
 * Formats rate limit result into standard response headers
 */
export function getRateLimitHeaders(res: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(res.limit),
    "X-RateLimit-Remaining": String(res.remaining),
    "X-RateLimit-Reset": String(res.reset),
  };
  if (!res.allowed) {
    headers["Retry-After"] = String(res.retryAfter);
  }
  return headers;
}

/**
 * Sanitizes user input string: strips non-printable ASCII control characters, trims whitespace, and limits length.
 * Does not entity-encode characters to avoid corrupting cryptographic tokens, hashes, and secrets.
 */
export function sanitizeInputString(raw: unknown, maxLength = 256): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\x00-\x1F\x7F]/g, "") // Strip control characters
    .trim()
    .slice(0, maxLength);
}

// Durable vendor quotas are managed via Postgres in lib/db.ts
/**
 * Checks and increments the daily transaction/gas quota for an authenticated vendor wallet
 * Default limit: 50 dispensing transactions per 24-hour UTC day
 */
export async function checkVendorDailyQuota(
  vendorAddress: string,
  limit = 50
): Promise<{ allowed: boolean; count: number; remaining: number }> {
  const cleanVendor = vendorAddress.toLowerCase();
  const dayKey = `vendor-daily:${cleanVendor}:${new Date().toISOString().slice(0, 10)}`;

  if (isUpstashConfigured()) {
    try {
      const redis = Redis.fromEnv();
      const count = await redis.incr(dayKey);
      if (count === 1) {
        await redis.expire(dayKey, 86400); // 24 hours
      }
      return {
        allowed: count <= limit,
        count,
        remaining: Math.max(0, limit - count),
      };
    } catch (err) {
      console.warn("[RateLimit] Upstash quota error, falling back to database/in-memory:", err);
    }
  }

  // Fallback to durable Postgres database (with in-memory fallback)
  return checkAndIncrementVendorQuotaDb(cleanVendor, limit);
}

/**
 * Refunds a daily transaction quota for an authenticated vendor wallet on pre-broadcast failure
 */
export async function refundVendorDailyQuota(vendorAddress: string): Promise<void> {
  return refundVendorQuotaDb(vendorAddress);
}

/**
 * Validates Ethereum addresses
 */
export function isValidEthAddress(address: unknown): address is string {
  if (typeof address !== "string") return false;
  return /^0x[0-9a-fA-F]{40}$/.test(address.trim());
}

/**
 * Safely parses and bounds a positive integer
 */
export function parseSafePositiveInt(raw: unknown, max = Number.MAX_SAFE_INTEGER): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0 || num > max) {
    return null;
  }
  return num;
}
