import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  setMockNeonPool,
  consumeResetNonceDb,
  withRelayerLock,
  checkAndIncrementVendorQuotaDb,
  checkAndIncrementTenantQuotaDb,
  reserveSaleIdempotencyKey,
  getSealRecord,
  isDemoSandboxUnit,
  DurableStoreUnavailable,
} from "../src/lib/db";
import { POST as sealResetPost } from "../src/app/api/pos/seal/reset/route";
import { POST as posVerifyPost } from "../src/app/api/pos/verify/route";
import { POST as posSellPost } from "../src/app/api/pos/sell/route";
import { registerTenantInMemory, hashApiKey } from "../src/lib/tenantAuth";
import { ethers } from "ethers";

vi.mock("@/lib/rateLimit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rateLimit")>();
  return {
    ...actual,
    checkRateLimitAsync: vi.fn().mockResolvedValue({
      allowed: true,
      limit: 120,
      remaining: 119,
      reset: Math.ceil(Date.now() / 1000) + 60,
      retryAfter: 0,
    }),
  };
});

// Registered test tenant with known API key for route-level tests
const TEST_TENANT_API_KEY = "fail-closed-test-key-2026";
registerTenantInMemory({
  id: "fail-closed-test-tenant",
  name: "Fail-Closed Test Tenant",
  apiKeyHash: hashApiKey(TEST_TENANT_API_KEY),
  tier: "enterprise",
  dailyQuota: 1000,
  allowedVendors: ["*"],
  status: "active",
});

// Mock getPharmaTreeContract to satisfy role checks in failClosed tests
let mockContractSignerAddress = "";
vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: (target: string, runner?: any) => {
      return {
        target,
        runner,
        hasRole: () => Promise.resolve(true),
        unitCounter: () => Promise.resolve(BigInt(100)),
        recalledRoots: () => Promise.resolve(false),
        unitBySerialHash: () => Promise.resolve(BigInt(0)),
        getUnitDetails: () => Promise.resolve({
          parentId: BigInt(0),
          rootId: BigInt(1),
          level: BigInt(3),
          quantity: BigInt(10),
          manufacturer: mockContractSignerAddress || "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
          status: 0,
          currentOwner: mockContractSignerAddress || "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
          pendingReceiver: ethers.ZeroAddress,
          metadata: "Test Medicine",
        }),
        admin: () => Promise.resolve(mockContractSignerAddress || "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"),
      } as unknown as ethers.Contract;
    },
  };
});

// Mock Neon Pool that throws connectivity errors
const failingNeonPool: any = {
  query: vi.fn().mockRejectedValue(new Error("Neon connection failed: simulated database outage")),
  connect: vi.fn().mockRejectedValue(new Error("Neon connection failed: simulated database outage")),
};

describe("Step 1.6: Fail-Closed Security State (SEC-P2-003/007)", () => {
  const originalEnv = process.env.NODE_ENV;
  const originalSandbox = process.env.DEMO_SANDBOX_ENABLED;
  const originalContract = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT;
  const originalChainId = process.env.NEXT_PUBLIC_CHAIN_ID;
  const originalUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const originalUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.DEMO_SANDBOX_ENABLED = "false";
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
    process.env.NEXT_PUBLIC_CHAIN_ID = "11155111";
    process.env.UPSTASH_REDIS_REST_URL = "https://mock.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "mock-token";
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
    if (originalSandbox) process.env.DEMO_SANDBOX_ENABLED = originalSandbox;
    else delete process.env.DEMO_SANDBOX_ENABLED;
    if (originalContract) process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = originalContract;
    if (originalChainId) process.env.NEXT_PUBLIC_CHAIN_ID = originalChainId;
    if (originalUpstashUrl) process.env.UPSTASH_REDIS_REST_URL = originalUpstashUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (originalUpstashToken) process.env.UPSTASH_REDIS_REST_TOKEN = originalUpstashToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
    setMockNeonPool(null);
  });

  describe("Administrative Reset Nonce Consumption Fail-Closed", () => {
    it("should throw DurableStoreUnavailable when database is down in production", async () => {
      setMockNeonPool(failingNeonPool);
      await expect(
        consumeResetNonceDb("test-nonce-123", 101, 11155111, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc")
      ).rejects.toThrow(DurableStoreUnavailable);
    });

    it("should throw DurableStoreUnavailable if neonPool is completely unconfigured in production", async () => {
      setMockNeonPool(null);
      await expect(
        consumeResetNonceDb("test-nonce-456", 101, 11155111, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc")
      ).rejects.toThrow(DurableStoreUnavailable);
    });

    it("should return HTTP 503 STORE_UNAVAILABLE and not consume nonce in memory when DB is down", async () => {
      setMockNeonPool(failingNeonPool);

      const wallet = ethers.Wallet.createRandom();
      mockContractSignerAddress = wallet.address;
      const unitId = 101;
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      const deadline = Math.floor(Date.now() / 1000) + 300;

      const domain = {
        name: "PharmaTree",
        version: "2",
        chainId: 11155111,
        verifyingContract: "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc",
      };
      const types = {
        ResetSeal: [
          { name: "unitId", type: "uint256" },
          { name: "nonce", type: "bytes32" },
          { name: "deadline", type: "uint256" },
        ],
      };
      const value = {
        unitId,
        nonce,
        deadline,
      };

      const signature = await wallet.signTypedData(domain, types, value);

      const req = new NextRequest("http://localhost:3000/api/pos/seal/reset", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.1",
        },
        body: JSON.stringify({
          unitId,
          callerAddress: wallet.address,
          signature,
          nonce,
          deadline,
        }),
      });

      const res = await sealResetPost(req);
      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.error).toBe("STORE_UNAVAILABLE");

      // Verify that the nonce was NOT consumed: in dev/recovered mode, consuming this nonce succeeds
      (process.env as Record<string, string | undefined>).NODE_ENV = "development";
      setMockNeonPool(null);
      const recoverResult = await consumeResetNonceDb(nonce, unitId, 11155111, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc");
      expect(recoverResult.success).toBe(true);
    });
  });

  describe("Distributed Relayer Advisory Lock Fail-Closed", () => {
    it("should throw DurableStoreUnavailable in production when database is unavailable", async () => {
      setMockNeonPool(failingNeonPool);
      await expect(
        withRelayerLock(async () => "executed")
      ).rejects.toThrow(DurableStoreUnavailable);
    });
  });

  describe("Vendor and Tenant Daily Quota Tracking Fail-Closed", () => {
    it("should throw DurableStoreUnavailable for vendor quota when DB is down in production", async () => {
      setMockNeonPool(failingNeonPool);
      await expect(
        checkAndIncrementVendorQuotaDb("0x1111111111111111111111111111111111111111", 50)
      ).rejects.toThrow(DurableStoreUnavailable);
    });

    it("should throw DurableStoreUnavailable for tenant quota when DB is down in production", async () => {
      setMockNeonPool(failingNeonPool);
      await expect(
        checkAndIncrementTenantQuotaDb("tenant-alpha", 50)
      ).rejects.toThrow(DurableStoreUnavailable);
    });
  });

  describe("Sales Idempotency Reservation & POS Sell Fail-Closed", () => {
    it("should throw DurableStoreUnavailable on reserveSaleIdempotencyKey when DB is down", async () => {
      setMockNeonPool(failingNeonPool);
      await expect(
        reserveSaleIdempotencyKey("idem-test-1", 101, 1)
      ).rejects.toThrow(DurableStoreUnavailable);
    });

    it("should return HTTP 503 STORE_UNAVAILABLE on /api/pos/sell when DB is down in production", async () => {
      setMockNeonPool(failingNeonPool);

      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.1",
          "x-tenant-key": TEST_TENANT_API_KEY,
          "idempotency-key": "idem-fail-closed-" + Date.now(),
        },
        body: JSON.stringify({
          unitId: 1,
          quantity: 1,
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.error).toBe("STORE_UNAVAILABLE");
      expect(data.success).toBe(false);
    });
  });

  describe("Scratch Seal Verification Fail-Closed & Demo Sandbox Sandboxing", () => {
    it("should reject non-demo unit seal lookup and throw DurableStoreUnavailable when DB is down in production", async () => {
      setMockNeonPool(failingNeonPool);
      const nonDemoUnit = "999";
      await expect(
        getSealRecord(nonDemoUnit)
      ).rejects.toThrow(DurableStoreUnavailable);
    });

    it("should return HTTP 200 on /api/pos/verify with authentic: true and sealStoreDegraded: true when DB is down", async () => {
      setMockNeonPool(failingNeonPool);
      process.env.DEMO_SANDBOX_ENABLED = "false";

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.1",
        },
        body: JSON.stringify({
          unitId: 1,
          scratchSecret: "ABCDEF123456",
        }),
      });

      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.authentic).toBe(true);
      expect(data.tamperSealStatus).toBe("unverified");
      expect(data.sealStoreDegraded).toBe(true);
    });

    it("should return null for getSealRecord when DB query returns 0 rows without throwing DurableStoreUnavailable", async () => {
      const emptyNeonPool = {
        query: async () => ({ rows: [] }),
      };
      setMockNeonPool(emptyNeonPool as any);
      const seal = await getSealRecord("9999");
      expect(seal).toBeNull();
    });

    it("should enforce strict conditions for demo sandbox fixture loading (isDemoSandboxUnit)", () => {
      process.env.DEMO_SANDBOX_ENABLED = "true";
      // Unit 1 on demo allowlist, matching chain and contract
      expect(isDemoSandboxUnit(1, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc", 11155111)).toBe(true);

      // Non-allowlist unit
      expect(isDemoSandboxUnit(999, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc", 11155111)).toBe(false);

      // Wrong contract
      expect(isDemoSandboxUnit(1, "0x000000000000000000000000000000000000dEaD", 11155111)).toBe(false);

      // Wrong chain
      expect(isDemoSandboxUnit(1, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc", 1)).toBe(false);

      // When DEMO_SANDBOX_ENABLED is false, even unit 1 returns false
      process.env.DEMO_SANDBOX_ENABLED = "false";
      expect(isDemoSandboxUnit(1, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc", 11155111)).toBe(false);
    });
  });
});
