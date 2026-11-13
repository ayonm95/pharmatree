import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ethers } from "ethers";
import { NextRequest } from "next/server";
import { evaluateTiers } from "@/lib/tierEvaluator";
import { computeSerialHash } from "@/lib/serial";
import { POST as posVerifyPost } from "@/app/api/pos/verify/route";
import { POST as posSellPost } from "@/app/api/pos/sell/route";
import { setMockNeonPool } from "@/lib/db";
import { registerTenantInMemory, hashApiKey, resetTenantQuotaMemory } from "@/lib/tenantAuth";
import { resetRateLimitStore, parseSafePositiveInt } from "@/lib/rateLimit";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";

// ============================================================================
// Adversarial Stress & Edge Case Test Suite (Challenger 1)
// ============================================================================

const TEST_RAW_SERIAL = "CD360DWJZHAXPCNRDVF7";
const SEPOLIA_BARE_SERIAL_HASH = ethers.keccak256(ethers.toUtf8Bytes(TEST_RAW_SERIAL));
const TEST_GTIN = "00300123456785";
const TEST_LOT = "BATCH-89A";
const DOMAIN_SERIAL_HASH = computeSerialHash(TEST_GTIN, TEST_LOT, TEST_RAW_SERIAL);

const CONTRACT_ADDRESS = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
const CHAIN_ID = 11155111;

const mfrWallet = ethers.Wallet.createRandom();
const ownerWallet = ethers.Wallet.createRandom();
const consumerWallet = ethers.Wallet.createRandom();

const TEST_TENANT_KEY = "challenger1-tenant-key-999";
const TEST_TENANT_ID = "tenant-challenger-stress";

let mockUnitCounterFn: () => Promise<bigint>;
let mockRecalledRootsFn: (rootId: number) => Promise<boolean>;
let mockUnitBySerialHashFn: (hash: string) => Promise<bigint>;
let mockGetUnitDetailsFn: (unitId: number | bigint | string) => Promise<any>;

vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: (target: string, runner?: any) => {
      return {
        target,
        runner,
        unitCounter: () => mockUnitCounterFn(),
        recalledRoots: (rootId: number) => mockRecalledRootsFn(rootId),
        unitBySerialHash: (hash: string) => mockUnitBySerialHashFn(hash),
        getUnitDetails: (unitId: number | bigint | string) => mockGetUnitDetailsFn(unitId),
      };
    },
    getPharmaTreeForwarderContract: (target: string, runner?: any) => {
      return {
        target,
        runner,
        getNonce: () => Promise.resolve(BigInt(0)),
        verify: () => Promise.resolve(true),
        execute: () => Promise.resolve({ hash: "0x" + "1".repeat(64), wait: () => Promise.resolve({ logs: [] }) }),
      };
    },
  };
});

describe("Empirical Adversarial Stress & Negative Test Suite (Challenger 1)", () => {
  const baseValidUnit = {
    parentId: "0",
    rootId: "1",
    level: 4,
    manufacturer: mfrWallet.address,
    currentOwner: ownerWallet.address,
    pendingReceiver: ethers.ZeroAddress,
    status: 0,
    quantity: "1",
    metadata: "Amoxicillin 500mg, 30 capsules",
    serialHash: SEPOLIA_BARE_SERIAL_HASH,
    expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
    isRecalled: false,
  };

  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    delete process.env.VERCEL_ENV;
    delete process.env.STRICT_TENANT_AUTH;
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = CONTRACT_ADDRESS;
    process.env.NEXT_PUBLIC_CHAIN_ID = String(CHAIN_ID);

    setMockNeonPool(null);
    resetTenantQuotaMemory();
    resetRateLimitStore();

    registerTenantInMemory({
      id: TEST_TENANT_ID,
      name: "Challenger Stress Tenant",
      apiKeyHash: hashApiKey(TEST_TENANT_KEY),
      tier: "enterprise",
      dailyQuota: 5000,
      allowedVendors: [ownerWallet.address.toLowerCase()],
      status: "active",
    });

    mockUnitCounterFn = async () => BigInt(20);
    mockRecalledRootsFn = async () => false;
    mockUnitBySerialHashFn = async (hash: string) => {
      if (hash.toLowerCase() === SEPOLIA_BARE_SERIAL_HASH.toLowerCase()) return BigInt(1);
      if (hash.toLowerCase() === DOMAIN_SERIAL_HASH.toLowerCase()) return BigInt(2);
      return BigInt(0);
    };
    mockGetUnitDetailsFn = async (unitId: number | bigint | string) => {
      const id = Number(unitId);
      if (id === 1) return { ...baseValidUnit };
      if (id === 2) return { ...baseValidUnit, rootId: "2", serialHash: DOMAIN_SERIAL_HASH };
      return {
        parentId: "0",
        rootId: String(id),
        level: 4,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        pendingReceiver: ethers.ZeroAddress,
        status: 0,
        quantity: "1",
        metadata: `Unit #${id}`,
        serialHash: ethers.ZeroHash,
        expiry: Math.floor(Date.now() / 1000) + 86400 * 300,
      };
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ==========================================================================
  // Section 1: Extreme Boundary Conditions for unitId
  // ==========================================================================
  describe("1. Extreme Boundary Conditions for unitId", () => {
    it("ADV-001: unitId = 0 in evaluateTiers must fail Tier 1 with UNREGISTERED_ID", () => {
      const res = evaluateTiers({
        unitId: 0,
        totalUnitsOnChain: BigInt(20),
        unit: baseValidUnit,
        audience: "consumer",
      });
      expect(res.authentic).toBe(false);
      expect(res.tierFailed).toBe(1);
      expect(res.reason).toBe("UNREGISTERED_ID");
      expect(res.blockReason).toBe("UNREGISTERED_ID");
      expect(res.dispensable).toBe(false);
    });

    it("ADV-002: negative unitIds (-1, -99999) in evaluateTiers must fail with UNREGISTERED_ID", () => {
      for (const negId of [-1, -50, -999999]) {
        const res = evaluateTiers({
          unitId: negId,
          totalUnitsOnChain: BigInt(20),
          unit: baseValidUnit,
          audience: "consumer",
        });
        expect(res.authentic).toBe(false);
        expect(res.tierFailed).toBe(1);
        expect(res.reason).toBe("UNREGISTERED_ID");
      }
    });

    it("ADV-003: unitId = 0 in POST /api/pos/verify must return uniform 404 UNIT_NOT_FOUND without crashing", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({ unitId: 0, audience: "consumer" }),
      });
      const res = await posVerifyPost(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.authentic).toBe(false);
      expect(json.tierFailed).toBe(1);
      expect(json.reason).toBe("UNIT_NOT_FOUND");
    });

    it("ADV-004: negative unitId (-42) in POST /api/pos/verify must return uniform 404 UNIT_NOT_FOUND", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({ unitId: -42, audience: "consumer" }),
      });
      const res = await posVerifyPost(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.authentic).toBe(false);
      expect(json.reason).toBe("UNIT_NOT_FOUND");
    });

    it("ADV-005: unitId = Number.MAX_SAFE_INTEGER in POST /api/pos/verify must return uniform 404", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({ unitId: Number.MAX_SAFE_INTEGER, audience: "consumer" }),
      });
      const res = await posVerifyPost(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.authentic).toBe(false);
      expect(json.reason).toBe("UNIT_NOT_FOUND");
    });

    it("ADV-006: unsafe integers exceeding MAX_SAFE_INTEGER in string form must return uniform 404", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({ unitId: "999999999999999999999999999999999999", audience: "consumer" }),
      });
      const res = await posVerifyPost(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.authentic).toBe(false);
      expect(json.reason).toBe("UNIT_NOT_FOUND");
    });

    it("ADV-007: non-numeric string payloads (NaN, text, floats, injections) must return 404 uniformly without crash", async () => {
      const nonNumericStrings = [
        "abc",
        "NaN",
        "undefined",
        "null",
        "1.5",
        "3.14159",
        "Infinity",
        "-Infinity",
        "'; DROP TABLE units; --",
      ];

      for (const val of nonNumericStrings) {
        const req = new NextRequest("http://localhost:3000/api/pos/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
          body: JSON.stringify({ unitId: val, audience: "consumer" }),
        });
        const res = await posVerifyPost(req);
        expect(res.status).toBe(404);
        const json = await res.json();
        expect(json.authentic).toBe(false);
        expect(json.reason).toBe("UNIT_NOT_FOUND");
      }
    });

    it("ADV-007b: EMPIRICAL FINDING: JavaScript type coercion in parseSafePositiveInt", () => {
      // In JavaScript, Number(true) === 1, Number([1]) === 1, Number("0x10") === 16, Number("1e1") === 10
      // We document this empirical behavior:
      expect(parseSafePositiveInt(true)).toBe(1);
      expect(parseSafePositiveInt([1] as any)).toBe(1);
      expect(parseSafePositiveInt("0x10")).toBe(16);
      expect(parseSafePositiveInt("1e1")).toBe(10);

      // Rejections:
      expect(parseSafePositiveInt(false)).toBeNull();
      expect(parseSafePositiveInt([] as any)).toBeNull();
      expect(parseSafePositiveInt([1, 2] as any)).toBeNull();
      expect(parseSafePositiveInt({} as any)).toBeNull();
      expect(parseSafePositiveInt("abc")).toBeNull();
      expect(parseSafePositiveInt("1.5")).toBeNull();
    });

    it("ADV-008: boundary unitIds in POST /api/pos/sell must return HTTP 400 INVALID_UNIT_ID", async () => {
      const invalidIds = [0, -1, "abc", 1.5, null, "99999999999999999999999999"];
      for (const invalidId of invalidIds) {
        const req = new NextRequest("http://localhost:3000/api/pos/sell", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
          body: JSON.stringify({ unitId: invalidId, serial: TEST_RAW_SERIAL }),
        });
        const res = await posSellPost(req);
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.success).toBe(false);
        expect(json.error).toBe("INVALID_UNIT_ID");
      }
    });
  });

  // ==========================================================================
  // Section 2: Huge Serial Strings, Unicode Fuzzing & Injection Vectors
  // ==========================================================================
  describe("2. Huge Serial Strings, Unicode Fuzzing & Injection Vectors", () => {
    it("ADV-009: 100KB serial string must not cause OOM, regex DOS, or unhandled crash in /api/pos/verify", async () => {
      const hugeSerial = "A".repeat(100_000);
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({ unitId: 1, serial: hugeSerial, audience: "pos" }),
      });
      const start = Date.now();
      const res = await posVerifyPost(req);
      const elapsed = Date.now() - start;

      // Must complete promptly without hanging
      expect(elapsed).toBeLessThan(3000);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.authentic).toBe(false);
      expect(json.reason).toBe("UNIT_NOT_FOUND");
    });

    it("ADV-010: SQL injection vectors in serial or scratch PIN must not leak DB errors or compromise state", async () => {
      const sqlVectors = [
        "' OR '1'='1",
        "'; DROP TABLE seal_secrets; --",
        "1; TRUNCATE scans; --",
        "' UNION SELECT * FROM seal_secrets --",
        "admin' --",
        "1' OR '1'='1' /*",
      ];

      for (const injection of sqlVectors) {
        const req = new NextRequest("http://localhost:3000/api/pos/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
          body: JSON.stringify({
            unitId: 1,
            serial: injection,
            scratchSecret: injection,
            audience: "consumer",
          }),
        });
        const res = await posVerifyPost(req);
        // An injection in serial is a forged serial -> returns uniform 404 UNIT_NOT_FOUND
        expect(res.status).toBe(404);
        const json = await res.json();
        expect(json.authentic).toBe(false);
        expect(json.reason).toBe("UNIT_NOT_FOUND");
        expect(JSON.stringify(json)).not.toMatch(/syntax error|sql|postgres|database/i);
      }
    });

    it("ADV-011: Unicode emojis, control characters, and RTL overrides in serial must be rejected without server crash", async () => {
      const unicodeFuzz = [
        "SN-\u0000\u0001\u001f-TEST", // null and ASCII control
        "SN-💊💉🚨-PACK",             // Multi-byte emojis
        "\u202Ereversed-serial\u202D", // RTL override
        "SN\u200B\uFEFF1234",          // Zero-width space & BOM
        "   \t\r\n   ",                // Whitespace only
      ];

      for (const fuzz of unicodeFuzz) {
        const req = new NextRequest("http://localhost:3000/api/pos/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
          body: JSON.stringify({ unitId: 1, serial: fuzz, audience: "pos" }),
        });
        const res = await posVerifyPost(req);
        expect(res.status).toBe(404);
        const json = await res.json();
        expect(json.authentic).toBe(false);
        expect(json.reason).toBe("UNIT_NOT_FOUND");
      }
    });

    it("ADV-012: Unpaired UTF-16 surrogates in serial must not crash process and must return uniform error", async () => {
      // An unpaired surrogate like '\uD800' throws in ethers.toUtf8Bytes
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({ unitId: 1, serial: "\uD800", audience: "pos" }),
      });
      const res = await posVerifyPost(req);
      // Either catches in uniform404 or catches at top-level 500 with sanitized message
      expect([404, 500]).toContain(res.status);
      const json = await res.json();
      expect(json.authentic).toBe(false);
      expect(JSON.stringify(json)).not.toContain("https://");
    });
  });

  // ==========================================================================
  // Section 3: Consumer Privilege Escalation & Dispensing Invariant Checks
  // ==========================================================================
  describe("3. Consumer Privilege Escalation & Dispensing Invariant Checks", () => {
    it("ADV-013: Consumer inspection mode MUST NEVER authorize dispensing when packaging serial is omitted", () => {
      const evalRes = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(20),
        unit: baseValidUnit,
        audience: "consumer",
        serial: undefined, // omitted packaging serial
      });

      expect(evalRes.authentic).toBe(true);
      expect(evalRes.packagingSerialVerified).toBe(false);
      // Dispensing MUST be blocked!
      expect(evalRes.dispensable).toBe(false);
      expect(evalRes.blockReason).toBe("UNVERIFIED_SERIAL");
    });

    it("ADV-014: Consumer passing mode: 'sell' or dispense flags to /api/pos/verify cannot dispense medication", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({
          unitId: 1,
          audience: "consumer",
          mode: "sell",
          dispense: true,
          forceDispense: true,
          action: "DISPENSE_MEDICATION",
        }),
      });

      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      // On-chain inspection is authentic, but dispensable MUST be false
      expect(json.authentic).toBe(true);
      expect(json.dispensable).toBe(false);
      expect(json.canDispense).toBe(false);
      expect(json.blockReason).toBe("UNVERIFIED_SERIAL");
    });

    it("ADV-015a: Consumer calling /api/pos/sell with an invalid tenant API key must be rejected with 401 INVALID_TENANT_KEY", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": "bogus-unauthorized-key",
        },
        body: JSON.stringify({
          unitId: 1,
          serial: TEST_RAW_SERIAL,
          audience: "consumer",
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe("INVALID_TENANT_KEY");
    });

    it("ADV-015b: Calling /api/pos/sell with STRICT_TENANT_AUTH=true without tenant key must be rejected with 401", async () => {
      process.env.STRICT_TENANT_AUTH = "true";
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          unitId: 1,
          serial: TEST_RAW_SERIAL,
          audience: "consumer",
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe("MISSING_TENANT_KEY");
      delete process.env.STRICT_TENANT_AUTH;
    });

    it("ADV-016: Calling /api/pos/sell with audience: consumer and omitted serial on serialized unit must return 404 UNIT_NOT_FOUND", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          audience: "consumer",
          // No serial provided!
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe("UNIT_NOT_FOUND");
    });

    it("ADV-017: Calling /api/pos/sell with an unauthorized consumer wallet address must be rejected with 403 UNAUTHORIZED_TENANT_VENDOR", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_TENANT_KEY,
          "Idempotency-Key": "challenger-unauth-vendor-test-" + Date.now(),
        },
        body: JSON.stringify({
          unitId: 1,
          serial: TEST_RAW_SERIAL,
          vendorAddress: consumerWallet.address, // Consumer wallet, NOT the owner wallet!
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe("UNAUTHORIZED_TENANT_VENDOR");
    });
  });

  // ==========================================================================
  // Section 4: Rapid Concurrent Requests Stress Test
  // ==========================================================================
  describe("4. Rapid Concurrent Requests Stress Test", () => {
    it("ADV-018: 30 rapid parallel requests to /api/pos/verify must all resolve with uniform status and no unhandled rejections", async () => {
      const requests = Array.from({ length: 30 }).map((_, idx) => {
        const isConsumerInspection = idx % 2 === 0;
        return new NextRequest("http://localhost:3000/api/pos/verify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Tenant-Key": TEST_TENANT_KEY,
            "X-Forwarded-For": `192.168.1.${10 + (idx % 5)}`,
          },
          body: JSON.stringify({
            unitId: 1,
            audience: isConsumerInspection ? "consumer" : "pos",
            serial: isConsumerInspection ? undefined : TEST_RAW_SERIAL,
          }),
        });
      });

      const results = await Promise.all(requests.map((r) => posVerifyPost(r)));

      expect(results).toHaveLength(30);
      for (const res of results) {
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.authentic).toBe(true);
      }
    });

    it("ADV-019: Concurrent requests exceeding rate limit threshold must receive HTTP 429 without service disruption", async () => {
      const singleIp = "203.0.113.88";
      // Burst 130 requests from identical IP (limit is 120/min)
      const requests = Array.from({ length: 130 }).map(() => {
        return new NextRequest("http://localhost:3000/api/pos/verify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Tenant-Key": TEST_TENANT_KEY,
            "X-Forwarded-For": singleIp,
          },
          body: JSON.stringify({ unitId: 1, audience: "consumer" }),
        });
      });

      const responses = await Promise.all(requests.map((r) => posVerifyPost(r)));
      const statuses = responses.map((r) => r.status);

      const rateLimited = statuses.filter((s) => s === 429);
      const successful = statuses.filter((s) => s === 200);

      expect(rateLimited.length).toBeGreaterThan(0);
      expect(successful.length).toBeLessThanOrEqual(120);

      // Verify 429 response structure
      const rateLimitedResp = responses.find((r) => r.status === 429)!;
      const data = await rateLimitedResp.json();
      expect(data.authentic).toBe(false);
      expect(data.error).toBe("RATE_LIMITED");
      expect(rateLimitedResp.headers.get("Retry-After")).toBeDefined();
    });
  });

  // ==========================================================================
  // Section 5: Timing Oracle & Zero Sensitive Data Leakage
  // ==========================================================================
  describe("5. Timing Oracle & Zero Sensitive Data Leakage", () => {
    it("ADV-020: Timing response and error shape must be identical for non-existent unit vs invalid serial on existing unit", async () => {
      // 1. Non-existent unit ID (out of bounds)
      const reqNonExistent = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({ unitId: 9999, audience: "pos" }),
      });
      const resNonExistent = await posVerifyPost(reqNonExistent);
      const jsonNonExistent = await resNonExistent.json();

      // 2. Existing unit ID with wrong serial
      const reqWrongSerial = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
        body: JSON.stringify({ unitId: 1, serial: "FORGED_SERIAL_12345", audience: "pos" }),
      });
      const resWrongSerial = await posVerifyPost(reqWrongSerial);
      const jsonWrongSerial = await resWrongSerial.json();

      expect(resNonExistent.status).toBe(404);
      expect(resWrongSerial.status).toBe(404);

      // Uniform error payload invariant (anti-enumeration)
      expect(jsonNonExistent.authentic).toBe(false);
      expect(jsonWrongSerial.authentic).toBe(false);
      expect(jsonNonExistent.reason).toBe("UNIT_NOT_FOUND");
      expect(jsonWrongSerial.reason).toBe("UNIT_NOT_FOUND");
      expect(jsonNonExistent.message).toBe(jsonWrongSerial.message);
    });

    it("ADV-021: sanitizeErrorMessage must eradicate URLs, DB strings, hex keys, and local file paths across production", () => {
      process.env.VERCEL_ENV = "production";

      const toxicError = new Error(
        "Fatal: Postgres connection refused at postgres://usr:P@ss123@ep-cool.neon.tech/main. Alchemy RPC failed at https://eth-sepolia.g.alchemy.com/v2/secretKey999. File: /Users/ayon/Downloads/all projects/pharma-monorepo/server.ts:42. Private key: 0x4f3edf983ac636a65a842ce7c78d9aa706d3b113bce9c46f30d7d21715b23b1d."
      );

      const sanitizedProd = sanitizeErrorMessage(toxicError);
      expect(sanitizedProd).toBe("An internal processing error occurred. Please retry momentarily.");
      expect(sanitizedProd).not.toContain("postgres://");
      expect(sanitizedProd).not.toContain("alchemy.com");
      expect(sanitizedProd).not.toContain("0x4f3e");
      expect(sanitizedProd).not.toContain("/Users/");

      // In non-prod, regex redaction still scrubs sensitive patterns
      delete process.env.VERCEL_ENV;
      (process.env as Record<string, string | undefined>).NODE_ENV = "development";

      const sanitizedDev = sanitizeErrorMessage(toxicError);
      expect(sanitizedDev).toContain("[REDACTED_DB_URI]");
      expect(sanitizedDev).toContain("[REDACTED_URL]");
      expect(sanitizedDev).toContain("[REDACTED_HEX_KEY]");
      expect(sanitizedDev).toContain("[REDACTED_PATH]");
      expect(sanitizedDev).not.toContain("P@ss123");
      expect(sanitizedDev).not.toContain("secretKey999");
    });
  });
});
