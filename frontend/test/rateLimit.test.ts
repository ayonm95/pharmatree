import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  getClientIp,
  normalizeIp,
  checkVendorDailyQuota,
  checkRateLimitAsync,
  getRateLimitHeaders,
  simulateRedisError,
  resetRateLimitStore,
  type RateLimitResult,
} from "../src/lib/rateLimit";
import { hashClientIp, checkAndIncrementVendorQuotaDb } from "../src/lib/db";
import { NextRequest } from "next/server";
import { POST as posSellPost } from "../src/app/api/pos/sell/route";
import { Ratelimit } from "@upstash/ratelimit";

let mockRedisTimeout = false;

vi.mock("@upstash/ratelimit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@upstash/ratelimit")>();
  class MockRatelimit extends actual.Ratelimit {
    constructor(config: any) {
      super(config);
      const originalLimit = this.limit.bind(this);
      this.limit = async (id: string, req?: any) => {
        if (mockRedisTimeout) {
          return {
            success: true,
            limit: 0,
            remaining: 0,
            reset: 0,
            pending: Promise.resolve(),
            reason: "timeout",
          } as any;
        }
        return originalLimit(id, req);
      };
    }
  }
  return {
    ...actual,
    Ratelimit: MockRatelimit,
  };
});

describe("Platform Security, IP Resolution & Vendor Quotas", () => {
  describe("Trusted Platform Header Resolution", () => {
    it("should prioritize x-vercel-forwarded-for over standard forwarded headers", () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        headers: {
          "x-vercel-forwarded-for": "198.51.100.55, 10.0.0.1",
          "x-forwarded-for": "203.0.113.1",
        },
      });
      expect(getClientIp(req)).toBe("198.51.100.55");
    });

    it("should prioritize x-real-ip if x-vercel-forwarded-for is missing", () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        headers: {
          "x-real-ip": "192.0.2.77",
          "x-forwarded-for": "10.0.0.2",
        },
      });
      expect(getClientIp(req)).toBe("192.0.2.77");
    });

    it("should correctly handle Cloudflare cf-connecting-ip", () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        headers: {
          "cf-connecting-ip": "198.51.100.99",
        },
      });
      expect(getClientIp(req)).toBe("198.51.100.99");
    });

    it("should strictly enforce single header when TRUSTED_PROXY is set", () => {
      const orig = process.env.TRUSTED_PROXY;
      try {
        process.env.TRUSTED_PROXY = "cloudflare";
        const req = new NextRequest("http://localhost:3000/api/pos/verify", {
          headers: {
            "x-vercel-forwarded-for": "10.99.99.99", // Spoofed header
            "cf-connecting-ip": "198.51.100.42",    // True Cloudflare IP
          },
        });
        expect(getClientIp(req)).toBe("198.51.100.42");
      } finally {
        process.env.TRUSTED_PROXY = orig;
      }
    });

    it("should bucket IPv6 addresses into /64 network CIDR prefixes", () => {
      const req1 = new NextRequest("http://localhost:3000/api/pos/verify", {
        headers: { "x-real-ip": "2001:0db8:85a3:0000:0000:8a2e:0370:7334" },
      });
      const req2 = new NextRequest("http://localhost:3000/api/pos/verify", {
        headers: { "x-real-ip": "2001:0db8:85a3:0000:ffff:ffff:ffff:ffff" },
      });
      const ip1 = getClientIp(req1);
      const ip2 = getClientIp(req2);
      expect(ip1).toBe(ip2);
      expect(ip1).toBe("2001:0db8:85a3:0000::/64");
    });

    it("should strictly pin to x-vercel-forwarded-for and reject spoofed x-forwarded-for without fallback", () => {
      const orig = process.env.TRUSTED_PROXY;
      try {
        process.env.TRUSTED_PROXY = "vercel";

        // Case 1: Attacker sends spoofed x-forwarded-for alongside valid edge x-vercel-forwarded-for
        const reqWithBoth = new NextRequest("http://localhost:3000/api/pos/sell", {
          headers: {
            "x-forwarded-for": "10.99.99.99",
            "x-vercel-forwarded-for": "203.0.113.195, 10.0.0.1",
          },
        });
        expect(getClientIp(reqWithBoth)).toBe("203.0.113.195");

        // Case 2: Attacker sends spoofed x-forwarded-for with NO x-vercel-forwarded-for
        // Must NOT fall back to x-forwarded-for; must return secure loopback bucket 127.0.0.1
        const reqSpoofedOnly = new NextRequest("http://localhost:3000/api/pos/sell", {
          headers: {
            "x-forwarded-for": "198.51.100.42",
          },
        });
        expect(getClientIp(reqSpoofedOnly)).toBe("127.0.0.1");
      } finally {
        process.env.TRUSTED_PROXY = orig;
      }
    });

    it("should default to 127.0.0.1 in production when unpinned and without Vercel headers", () => {
      const origEnv = process.env.NODE_ENV;
      const origProxy = process.env.TRUSTED_PROXY;
      const origVercel = process.env.VERCEL;
      try {
        (process.env as Record<string, string | undefined>).NODE_ENV = "production";
        delete process.env.TRUSTED_PROXY;
        delete process.env.VERCEL;

        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          headers: {
            "x-forwarded-for": "203.0.113.1",
            "cf-connecting-ip": "198.51.100.1",
          },
        });
        expect(getClientIp(req)).toBe("127.0.0.1");
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
        if (origProxy) process.env.TRUSTED_PROXY = origProxy;
        if (origVercel) process.env.VERCEL = origVercel;
      }
    });

    it("should safely sanitize multi-IP chains with irregular whitespace and empty first tokens", () => {
      const orig = process.env.TRUSTED_PROXY;
      try {
        process.env.TRUSTED_PROXY = "vercel";

        // Irregular whitespace
        const reqWhitespace = new NextRequest("http://localhost:3000/api/pos/verify", {
          headers: {
            "x-vercel-forwarded-for": "   203.0.113.55   , 10.0.0.1, 192.168.1.1",
          },
        });
        expect(getClientIp(reqWhitespace)).toBe("203.0.113.55");

        // IPv6 address as the first hop in a proxy chain
        const reqIpv6Chain = new NextRequest("http://localhost:3000/api/pos/verify", {
          headers: {
            "x-vercel-forwarded-for": "2001:0db8:85a3:0000:0000:8a2e:0370:7334, 10.0.0.1",
          },
        });
        expect(getClientIp(reqIpv6Chain)).toBe("2001:0db8:85a3:0000::/64");

        // Empty first token in chain
        const reqEmptyChain = new NextRequest("http://localhost:3000/api/pos/verify", {
          headers: {
            "x-vercel-forwarded-for": ", 10.0.0.1",
          },
        });
        expect(getClientIp(reqEmptyChain)).toBe("127.0.0.1");
      } finally {
        process.env.TRUSTED_PROXY = orig;
      }
    });
  });

  describe("IP Address Normalization Edge Cases (normalizeIp)", () => {
    it("should strip port from IPv4 address without mangling into IPv6", () => {
      // Proxies forwarding client IP:PORT should not be converted into IPv6
      const result = normalizeIp("198.51.100.55:44321");
      expect(result).toBe("198.51.100.55");
    });

    it("should strip port and brackets from IPv6 address", () => {
      const result = normalizeIp("[2001:db8:85a3::1]:8080");
      expect(result).toBe("2001:0db8:85a3:0000::/64");
    });

    it("should unwrap IPv4-mapped IPv6 address and not collapse to ::/64", () => {
      // In dual-stack sockets, IPv4 connects as ::ffff:198.51.100.55
      const result = normalizeIp("::ffff:198.51.100.55");
      expect(result).toBe("198.51.100.55");
    });

    it("should discard malformed and script injection IP strings and default to 127.0.0.1", () => {
      expect(normalizeIp("<script>alert(1)</script>")).toBe("127.0.0.1");
      expect(normalizeIp("999.999.999.999")).toBe("127.0.0.1");
      expect(normalizeIp("not-an-ip-address")).toBe("127.0.0.1");
    });
  });

  describe("HMAC Server-Secret Client IP Hashing", () => {
    it("should produce consistent 32-character SHA-256 HMAC digests", () => {
      const ip = "203.0.113.195";
      const hash1 = hashClientIp(ip);
      const hash2 = hashClientIp(ip);
      expect(hash1).toBe(hash2);
      expect(hash1.length).toBe(32);
    });

    it("should produce different digests for different IP addresses", () => {
      const hashA = hashClientIp("198.51.100.1");
      const hashB = hashClientIp("198.51.100.2");
      expect(hashA).not.toBe(hashB);
    });
  });

  describe("Vendor Daily Gasless Quota Management", () => {
    it("should permit transactions up to the daily threshold (50 tx/day)", async () => {
      const vendor = "0xe88a5608b536bcc9d557823234baca9a00f2540b";
      const quota = await checkVendorDailyQuota(vendor, 50);
      expect(quota.allowed).toBe(true);
      expect(quota.count).toBeGreaterThanOrEqual(1);
      expect(quota.remaining).toBeLessThanOrEqual(50);
    });

    it("should reject transactions and return allowed: false when quota is exceeded", async () => {
      const testVendor = "0x1111222233334444555566667777888899990000";
      // Cap at 3 for rapid test execution
      const r1 = await checkAndIncrementVendorQuotaDb(testVendor, 3);
      expect(r1.allowed).toBe(true);
      const r2 = await checkAndIncrementVendorQuotaDb(testVendor, 3);
      expect(r2.allowed).toBe(true);
      const r3 = await checkAndIncrementVendorQuotaDb(testVendor, 3);
      expect(r3.allowed).toBe(true);
      expect(r3.remaining).toBe(0);

      // 4th request must be disallowed
      const r4 = await checkAndIncrementVendorQuotaDb(testVendor, 3);
      expect(r4.allowed).toBe(false);
      expect(r4.remaining).toBe(0);
    });

    it("should atomically handle simultaneous concurrent quota increments without lost updates", async () => {
      const concurrentVendor = `0x999988887777666655554444333322221111${Date.now().toString().slice(-4)}`;
      const maxLimit = 10;
      // Launch 10 simultaneous calls via Promise.all
      const results = await Promise.all(
        Array.from({ length: 10 }, () => checkAndIncrementVendorQuotaDb(concurrentVendor, maxLimit))
      );

      const allowedCount = results.filter((r) => r.allowed).length;
      expect(allowedCount).toBe(10);

      // All counts returned should span 1..10 with strictly no duplicate counts
      const counts = results.map((r) => r.count).sort((a, b) => a - b);
      expect(counts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      // The 11th request must be disallowed
      const overflow = await checkAndIncrementVendorQuotaDb(concurrentVendor, maxLimit);
      expect(overflow.allowed).toBe(false);
      expect(overflow.remaining).toBe(0);
    });
  });

  describe("Trusted Proxy & Header Spoofing Defenses (SEC-P2-005)", () => {
    it("should ignore spoofed cf-connecting-ip in vercel mode", () => {
      const orig = process.env.TRUSTED_PROXY;
      try {
        process.env.TRUSTED_PROXY = "vercel";
        // Spoofed cf-connecting-ip with valid x-vercel-forwarded-for
        const req1 = new NextRequest("http://localhost:3000/api/pos/verify", {
          headers: {
            "cf-connecting-ip": "1.2.3.4",
            "x-vercel-forwarded-for": "203.0.113.195, 10.0.0.1",
          },
        });
        expect(getClientIp(req1)).toBe("203.0.113.195");

        // Spoofed cf-connecting-ip without x-vercel-forwarded-for falls back to 127.0.0.1
        const req2 = new NextRequest("http://localhost:3000/api/pos/verify", {
          headers: {
            "cf-connecting-ip": "1.2.3.4",
          },
        });
        expect(getClientIp(req2)).toBe("127.0.0.1");
      } finally {
        process.env.TRUSTED_PROXY = orig;
      }
    });

    it("should ignore spoofed headers when TRUSTED_PROXY=disabled", () => {
      const orig = process.env.TRUSTED_PROXY;
      try {
        process.env.TRUSTED_PROXY = "disabled";
        const req = new NextRequest("http://localhost:3000/api/pos/verify", {
          headers: {
            "x-vercel-forwarded-for": "10.0.0.1",
            "cf-connecting-ip": "10.0.0.2",
          },
        });
        expect(getClientIp(req)).toBe("127.0.0.1");
      } finally {
        process.env.TRUSTED_PROXY = orig;
      }
    });
  });

  describe("Sliding Window Rate Limiting (SEC-P2-006)", () => {
    beforeEach(() => {
      resetRateLimitStore();
      simulateRedisError(false);
    });

    it("should allow 30 requests and reject request 31 with 429 and Retry-After", async () => {
      const ip = "192.0.2.111";
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        headers: { "x-vercel-forwarded-for": ip },
      });

      // 30 requests should be permitted
      for (let i = 1; i <= 30; i++) {
        const res = await checkRateLimitAsync(req, {
          limit: 30,
          windowMs: 60 * 1000,
          prefix: "pos-sell-ip-test",
        });
        expect(res.allowed).toBe(true);
        expect(res.remaining).toBe(30 - i);
      }

      // Request 31 must be blocked
      const blocked = await checkRateLimitAsync(req, {
        limit: 30,
        windowMs: 60 * 1000,
        prefix: "pos-sell-ip-test",
      });
      expect(blocked.allowed).toBe(false);
      expect(blocked.remaining).toBe(0);
      expect(blocked.retryAfter).toBeGreaterThan(0);

      const headers = getRateLimitHeaders(blocked);
      expect(headers["Retry-After"]).toBeDefined();
      expect(Number(headers["Retry-After"])).toBeGreaterThan(0);
    });

    it("should enforce tenant sliding window limit (120 req/min)", async () => {
      const tenantId = "test-tenant-pharma-1";
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        headers: { "x-vercel-forwarded-for": "198.51.100.1" },
      });

      for (let i = 1; i <= 120; i++) {
        const res = await checkRateLimitAsync(req, {
          limit: 120,
          windowMs: 60 * 1000,
          prefix: "pos-sell-tenant-test",
          customKey: tenantId,
        });
        expect(res.allowed).toBe(true);
      }

      const blocked = await checkRateLimitAsync(req, {
        limit: 120,
        windowMs: 60 * 1000,
        prefix: "pos-sell-tenant-test",
        customKey: tenantId,
      });
      expect(blocked.allowed).toBe(false);
      expect(blocked.remaining).toBe(0);
      expect(blocked.retryAfter).toBeGreaterThan(0);
    });

    it("should enforce 30 requests/min limit at route-level on /api/pos/sell with standard 429 body", async () => {
      resetRateLimitStore();
      const testIp = "198.51.100.77";

      // Simulate 30 rapid dispense requests from the same client IP
      for (let i = 1; i <= 30; i++) {
        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-vercel-forwarded-for": testIp,
            "x-tenant-key": "demo-tenant-key",
          },
          body: JSON.stringify({ unitId: 1 }),
        });

        const res = await posSellPost(req);
        // Should NOT be rate limited by IP
        expect(res.status).not.toBe(429);
        expect(res.headers.get("X-RateLimit-Limit")).toBe("30");
        expect(Number(res.headers.get("X-RateLimit-Remaining"))).toBe(30 - i);
        expect(res.headers.get("Retry-After")).toBeNull();
      }

      // 31st request must receive HTTP 429
      const req31 = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": testIp,
          "x-tenant-key": "demo-tenant-key",
        },
        body: JSON.stringify({ unitId: 1 }),
      });

      const res31 = await posSellPost(req31);
      expect(res31.status).toBe(429);
      const data = await res31.json();
      expect(data.success).toBe(false);
      expect(data.error).toBe("RATE_LIMITED");
      expect(res31.headers.get("X-RateLimit-Limit")).toBe("30");
      expect(res31.headers.get("X-RateLimit-Remaining")).toBe("0");
      expect(Number(res31.headers.get("Retry-After"))).toBeGreaterThan(0);
    });

    it("should isolate rate limit buckets between client IP and authenticated tenant", async () => {
      resetRateLimitStore();
      const tenantA = "pharma-chain-alpha";
      const tenantB = "pharma-chain-beta";

      const reqA = new NextRequest("http://localhost:3000/api/pos/sell", {
        headers: { "x-vercel-forwarded-for": "192.0.2.200" },
      });

      // Exhaust Tenant A's 120 allowance
      for (let i = 1; i <= 120; i++) {
        const resA = await checkRateLimitAsync(reqA, {
          limit: 120,
          windowMs: 60 * 1000,
          prefix: "pos-sell-tenant-quota",
          customKey: tenantA,
        });
        expect(resA.allowed).toBe(true);
        expect(resA.remaining).toBe(120 - i);
      }

      // 121st request for Tenant A is blocked
      const blockedA = await checkRateLimitAsync(reqA, {
        limit: 120,
        windowMs: 60 * 1000,
        prefix: "pos-sell-tenant-quota",
        customKey: tenantA,
      });
      expect(blockedA.allowed).toBe(false);
      expect(blockedA.remaining).toBe(0);
      expect(blockedA.retryAfter).toBeGreaterThan(0);

      // Tenant B with the same IP remains completely unblocked on tenant tier
      const reqB = new NextRequest("http://localhost:3000/api/pos/sell", {
        headers: { "x-vercel-forwarded-for": "192.0.2.200" },
      });
      const resB = await checkRateLimitAsync(reqB, {
        limit: 120,
        windowMs: 60 * 1000,
        prefix: "pos-sell-tenant-quota",
        customKey: tenantB,
      });
      expect(resB.allowed).toBe(true);
      expect(resB.remaining).toBe(119);
    });

    it("should fail closed and return 503 on mocked Redis failure in pos/sell", async () => {
      const origEnv = process.env.NODE_ENV;
      try {
        simulateRedisError(true);
        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-vercel-forwarded-for": "203.0.113.88",
          },
          body: JSON.stringify({ unitId: 1 }),
        });

        const res = await posSellPost(req);
        expect(res.status).toBe(503);
        const data = await res.json();
        expect(data.error).toBe("RATE_LIMIT_SERVICE_UNAVAILABLE");
      } finally {
        simulateRedisError(false);
        (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
      }
    });

    it("should return standard HTTP headers on fail-closed 503 Redis connectivity error", async () => {
      const origEnv = process.env.NODE_ENV;
      try {
        simulateRedisError(true);
        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-vercel-forwarded-for": "203.0.113.99",
          },
          body: JSON.stringify({ unitId: 1 }),
        });

        const res = await posSellPost(req);
        expect(res.status).toBe(503);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error).toBe("RATE_LIMIT_SERVICE_UNAVAILABLE");

        // Assert exact standard headers on 503
        expect(res.headers.get("X-RateLimit-Limit")).toBe("30");
        expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
        expect(Number(res.headers.get("X-RateLimit-Reset"))).toBeGreaterThan(Math.floor(Date.now() / 1000));
        expect(res.headers.get("Retry-After")).toBe("60");
      } finally {
        simulateRedisError(false);
        (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
      }
    });

    it("should fail closed when Upstash ratelimit returns reason: timeout", async () => {
      const origUrl = process.env.UPSTASH_REDIS_REST_URL;
      const origToken = process.env.UPSTASH_REDIS_REST_TOKEN;
      process.env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock-token";
      mockRedisTimeout = true;
      resetRateLimitStore();

      try {
        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          headers: { "x-vercel-forwarded-for": "198.51.100.22" },
        });

        const result = await checkRateLimitAsync(req, {
          prefix: "pos-sell-ip-timeout",
          failClosed: true,
        });

        // Anti-Fail-Open Trap: A timeout must NOT be treated as allowed
        expect(result.allowed).toBe(false);
        expect(result.redisError).toBe(true);
        expect(result.retryAfter).toBe(60);
      } finally {
        mockRedisTimeout = false;
        resetRateLimitStore();
        if (origUrl) process.env.UPSTASH_REDIS_REST_URL = origUrl;
        else delete process.env.UPSTASH_REDIS_REST_URL;
        if (origToken) process.env.UPSTASH_REDIS_REST_TOKEN = origToken;
        else delete process.env.UPSTASH_REDIS_REST_TOKEN;
      }
    });

    it("should smoothly fall back to in-memory sliding window in dev/test when Upstash is unconfigured", async () => {
      const origEnv = process.env.NODE_ENV;
      const origUrl = process.env.UPSTASH_REDIS_REST_URL;
      const origToken = process.env.UPSTASH_REDIS_REST_TOKEN;
      (process.env as Record<string, string | undefined>).NODE_ENV = "test";
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      try {
        const req = new NextRequest("http://localhost:3000/api/scan", {
          headers: { "x-vercel-forwarded-for": "198.51.100.9" },
        });

        const result1 = await checkRateLimitAsync(req, {
          limit: 10,
          prefix: "scan-dev-test",
        });
        expect(result1.allowed).toBe(true);
        expect(result1.remaining).toBe(9);
        expect(result1.redisError).toBeUndefined();
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
        if (origUrl) process.env.UPSTASH_REDIS_REST_URL = origUrl;
        if (origToken) process.env.UPSTASH_REDIS_REST_TOKEN = origToken;
      }
    });

    it("should refuse sponsored sales in production without Upstash credentials (503)", async () => {
      const origEnv = process.env.NODE_ENV;
      const origUrl = process.env.UPSTASH_REDIS_REST_URL;
      const origToken = process.env.UPSTASH_REDIS_REST_TOKEN;
      try {
        (process.env as Record<string, string | undefined>).NODE_ENV = "production";
        delete process.env.UPSTASH_REDIS_REST_URL;
        delete process.env.UPSTASH_REDIS_REST_TOKEN;

        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-vercel-forwarded-for": "203.0.113.88",
          },
          body: JSON.stringify({ unitId: 1 }),
        });

        const res = await posSellPost(req);
        expect(res.status).toBe(503);
        const data = await res.json();
        expect(data.error).toBe("SPONSORED_SALES_DISABLED");
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
        if (origUrl) process.env.UPSTASH_REDIS_REST_URL = origUrl;
        if (origToken) process.env.UPSTASH_REDIS_REST_TOKEN = origToken;
      }
    });

    it("should allow pos-verify queries in production via in-memory limiter when Upstash is unconfigured", async () => {
      const origEnv = process.env.NODE_ENV;
      const origUrl = process.env.UPSTASH_REDIS_REST_URL;
      const origToken = process.env.UPSTASH_REDIS_REST_TOKEN;
      try {
        (process.env as Record<string, string | undefined>).NODE_ENV = "production";
        delete process.env.UPSTASH_REDIS_REST_URL;
        delete process.env.UPSTASH_REDIS_REST_TOKEN;

        const req = new NextRequest("http://localhost:3000/api/pos/verify", {
          headers: { "x-vercel-forwarded-for": "198.51.100.44" },
        });

        const result = await checkRateLimitAsync(req, {
          limit: 120,
          windowMs: 60 * 1000,
          prefix: "pos-verify",
        });

        // Verification query must smoothly succeed via in-memory sliding window, zero redisError
        expect(result.allowed).toBe(true);
        expect(result.remaining).toBe(119);
        expect(result.redisError).toBeUndefined();
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
        if (origUrl) process.env.UPSTASH_REDIS_REST_URL = origUrl;
        if (origToken) process.env.UPSTASH_REDIS_REST_TOKEN = origToken;
      }
    });

    it("should allow simulated sales in demo sandbox even when Upstash is unconfigured in production", async () => {
      const origEnv = process.env.NODE_ENV;
      const origUrl = process.env.UPSTASH_REDIS_REST_URL;
      const origToken = process.env.UPSTASH_REDIS_REST_TOKEN;
      const origSandbox = process.env.DEMO_SANDBOX_ENABLED;
      try {
        (process.env as Record<string, string | undefined>).NODE_ENV = "production";
        process.env.DEMO_SANDBOX_ENABLED = "true";
        delete process.env.UPSTASH_REDIS_REST_URL;
        delete process.env.UPSTASH_REDIS_REST_TOKEN;

        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          headers: { "x-vercel-forwarded-for": "198.51.100.55" },
        });

        const result = await checkRateLimitAsync(req, {
          limit: 30,
          windowMs: 60 * 1000,
          prefix: "pos-sell-ip",
          failClosed: true,
        });

        // In demo sandbox, simulated transactions don't burn relayer gas, so in-memory window is permitted
        expect(result.allowed).toBe(true);
        expect(result.redisError).toBeUndefined();
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
        if (origUrl) process.env.UPSTASH_REDIS_REST_URL = origUrl;
        if (origToken) process.env.UPSTASH_REDIS_REST_TOKEN = origToken;
        if (origSandbox) process.env.DEMO_SANDBOX_ENABLED = origSandbox;
        else delete process.env.DEMO_SANDBOX_ENABLED;
      }
    });

    it("should refuse sponsored sales in VERCEL_ENV=production even if DEMO_SANDBOX_ENABLED is true (SEC-1.14)", async () => {
      const origNodeEnv = process.env.NODE_ENV;
      const origVercelEnv = process.env.VERCEL_ENV;
      const origSandbox = process.env.DEMO_SANDBOX_ENABLED;
      const origUrl = process.env.UPSTASH_REDIS_REST_URL;
      const origToken = process.env.UPSTASH_REDIS_REST_TOKEN;

      try {
        (process.env as Record<string, string | undefined>).NODE_ENV = "production";
        (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";
        process.env.DEMO_SANDBOX_ENABLED = "true"; // Attacker attempts sandbox override in prod!
        delete process.env.UPSTASH_REDIS_REST_URL;
        delete process.env.UPSTASH_REDIS_REST_TOKEN;

        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-vercel-forwarded-for": "203.0.113.88",
            "x-tenant-key": "demo-tenant-key",
          },
          body: JSON.stringify({ unitId: 1 }),
        });

        const res = await posSellPost(req);
        // Must fail closed with 503 SPONSORED_SALES_DISABLED
        expect(res.status).toBe(503);
        const data = await res.json();
        expect(data.error).toBe("SPONSORED_SALES_DISABLED");
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
        if (origVercelEnv) (process.env as Record<string, string | undefined>).VERCEL_ENV = origVercelEnv;
        else delete process.env.VERCEL_ENV;
        if (origSandbox) process.env.DEMO_SANDBOX_ENABLED = origSandbox;
        else delete process.env.DEMO_SANDBOX_ENABLED;
        if (origUrl) process.env.UPSTASH_REDIS_REST_URL = origUrl;
        if (origToken) process.env.UPSTASH_REDIS_REST_TOKEN = origToken;
      }
    });

    it("should allow simulated sales in VERCEL_ENV=preview when DEMO_SANDBOX_ENABLED is true (SEC-1.14)", async () => {
      const origNodeEnv = process.env.NODE_ENV;
      const origVercelEnv = process.env.VERCEL_ENV;
      const origSandbox = process.env.DEMO_SANDBOX_ENABLED;
      const origUrl = process.env.UPSTASH_REDIS_REST_URL;
      const origToken = process.env.UPSTASH_REDIS_REST_TOKEN;

      try {
        (process.env as Record<string, string | undefined>).NODE_ENV = "production";
        (process.env as Record<string, string | undefined>).VERCEL_ENV = "preview";
        process.env.DEMO_SANDBOX_ENABLED = "true";
        delete process.env.UPSTASH_REDIS_REST_URL;
        delete process.env.UPSTASH_REDIS_REST_TOKEN;

        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          headers: { "x-vercel-forwarded-for": "198.51.100.55" },
        });

        const result = await checkRateLimitAsync(req, {
          limit: 30,
          windowMs: 60 * 1000,
          prefix: "pos-sell-ip",
          failClosed: true,
        });

        // In preview environments, simulated transactions don't burn relayer gas, so in-memory window is permitted
        expect(result.allowed).toBe(true);
        expect(result.redisError).toBeUndefined();
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
        if (origVercelEnv) (process.env as Record<string, string | undefined>).VERCEL_ENV = origVercelEnv;
        else delete process.env.VERCEL_ENV;
        if (origSandbox) process.env.DEMO_SANDBOX_ENABLED = origSandbox;
        else delete process.env.DEMO_SANDBOX_ENABLED;
        if (origUrl) process.env.UPSTASH_REDIS_REST_URL = origUrl;
        if (origToken) process.env.UPSTASH_REDIS_REST_TOKEN = origToken;
      }
    });
  });

  describe("RFC 6585 & RFC 7231 Response Header Standards", () => {
    it("should omit Retry-After header on successful allowed responses", () => {
      const allowedResult: RateLimitResult = {
        allowed: true,
        limit: 60,
        remaining: 45,
        reset: 1793859000,
        retryAfter: 0,
      };
      const headers = getRateLimitHeaders(allowedResult);
      expect(headers["X-RateLimit-Limit"]).toBe("60");
      expect(headers["X-RateLimit-Remaining"]).toBe("45");
      expect(headers["X-RateLimit-Reset"]).toBe("1793859000");
      expect(headers["Retry-After"]).toBeUndefined();
    });

    it("should include non-negative decimal integer Retry-After on blocked 429 responses conforming to RFC 7231", () => {
      const blockedResult: RateLimitResult = {
        allowed: false,
        limit: 30,
        remaining: 0,
        reset: 1793859000,
        retryAfter: 42,
      };
      const headers = getRateLimitHeaders(blockedResult);
      expect(headers["X-RateLimit-Limit"]).toBe("30");
      expect(headers["X-RateLimit-Remaining"]).toBe("0");
      expect(headers["X-RateLimit-Reset"]).toBe("1793859000");
      expect(headers["Retry-After"]).toBe("42");
      // RFC 7231 Section 7.1.3: delay-seconds must be a non-negative decimal integer
      expect(/^\d+$/.test(headers["Retry-After"])).toBe(true);
    });

    it("should include delta-seconds Retry-After on fail-closed 503 responses conforming to RFC 6585", () => {
      const failClosedResult: RateLimitResult = {
        allowed: false,
        limit: 30,
        remaining: 0,
        reset: Math.ceil(Date.now() / 1000) + 60,
        retryAfter: 60,
        redisError: true,
      };
      const headers = getRateLimitHeaders(failClosedResult);
      expect(headers["X-RateLimit-Limit"]).toBe("30");
      expect(headers["X-RateLimit-Remaining"]).toBe("0");
      expect(headers["Retry-After"]).toBe("60");
      expect(/^\d+$/.test(headers["Retry-After"])).toBe(true);
    });
  });
});
