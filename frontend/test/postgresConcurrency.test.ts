/**
 * Milestone M2: Postgres CI & Concurrency Test Suite
 *
 * Exercises real PostgreSQL concurrency locks, partial unique indexes,
 * atomic UPSERTs, single-use nonce consumption, and production fail-closed behavior.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";
import { Pool as PgPool } from "pg";
import { ethers } from "ethers";
import {
  neonPool,
  setMockNeonPool,
  initializeDatabasePool,
  initDbSchema,
  reserveSaleConcurrencySafe,
  recordFailedSealAttemptAtomic,
  consumeResetNonceDb,
  DurableStoreUnavailable,
} from "../src/lib/db";
import { POST as posSellPost } from "../src/app/api/pos/sell/route";
import { POST as sealResetPost } from "../src/app/api/pos/seal/reset/route";
import { registerTenantInMemory, hashApiKey } from "../src/lib/tenantAuth";

// Mock rate limiting to avoid transient 429 errors during concurrency tests
vi.mock("@/lib/rateLimit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rateLimit")>();
  return {
    ...actual,
    checkRateLimitAsync: vi.fn().mockResolvedValue({
      allowed: true,
      limit: 1000,
      remaining: 999,
      reset: Math.ceil(Date.now() / 1000) + 60,
      retryAfter: 0,
    }),
  };
});

// Mock contract signer address for EIP-712 verification in fail-closed route tests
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

// Register test tenant for POS sell route testing
const TEST_TENANT_API_KEY = "concurrency-test-tenant-key-2026";
registerTenantInMemory({
  id: "concurrency-test-tenant",
  name: "Concurrency Test Tenant",
  apiKeyHash: hashApiKey(TEST_TENANT_API_KEY),
  tier: "enterprise",
  dailyQuota: 10000,
  allowedVendors: ["*"],
  status: "active",
});

const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const hasRealDb = Boolean(databaseUrl);

/**
 * Security Guard: Refuses to execute destructive or live concurrency tests against
 * remote, cloud-hosted, non-local, or non-test databases.
 */
export function assertSafeTestDatabase(databaseUrl: string | undefined): void {
  if (!databaseUrl || databaseUrl.trim() === "") {
    throw new Error("[SECURITY GUARD] Refusing to run tests: DATABASE_URL is missing or empty.");
  }

  if (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production" ||
    process.env.APP_ENV === "production"
  ) {
    throw new Error("[SECURITY GUARD] Refusing to run database mutation tests when NODE_ENV, VERCEL_ENV, or APP_ENV is 'production'.");
  }

  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch (err: any) {
    throw new Error(`[SECURITY GUARD] Invalid DATABASE_URL format: ${err?.message || err}`);
  }

  const hostname = parsed.hostname.toLowerCase();
  const cleanHostname = hostname.replace(/^\[|\]$/g, "");

  const cloudKeywords = ["neon.tech", "aws", "rds", "supabase", "elephantsql", "render.com", "fly.dev"];
  if (cloudKeywords.some((kw) => hostname.includes(kw))) {
    throw new Error(`[SECURITY GUARD] Refusing to run destructive tests against remote/cloud database: ${hostname}`);
  }

  const allowedHosts = ["localhost", "127.0.0.1", "::1", "postgres", "0.0.0.0"];
  if (!allowedHosts.includes(hostname) && !allowedHosts.includes(cleanHostname)) {
    throw new Error(`[SECURITY GUARD] Host '${hostname}' is not an allowed local test host: [${allowedHosts.join(", ")}].`);
  }

  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  if (!dbName.includes("test")) {
    throw new Error(`[SECURITY GUARD] Refusing to run tests against non-test database: '${dbName}'. Database name must contain 'test'.`);
  }
}

describe("Milestone M2: Postgres CI & Concurrency Test Suite", () => {
  describe("Security Guard: assertSafeTestDatabase", () => {
    it("throws if databaseUrl is missing or empty", () => {
      expect(() => assertSafeTestDatabase(undefined)).toThrow(/missing or empty/);
      expect(() => assertSafeTestDatabase("")).toThrow(/missing or empty/);
      expect(() => assertSafeTestDatabase("   ")).toThrow(/missing or empty/);
    });

    it("throws if process.env.NODE_ENV, VERCEL_ENV, or APP_ENV is 'production'", () => {
      const origNodeEnv = process.env.NODE_ENV;
      const origVercelEnv = process.env.VERCEL_ENV;
      const origAppEnv = process.env.APP_ENV;
      const testDbUrl = "postgresql://postgres:pass@localhost:5432/pharmatree_test";

      try {
        (process.env as Record<string, string | undefined>).NODE_ENV = "production";
        expect(() => assertSafeTestDatabase(testDbUrl)).toThrow(/is 'production'/);
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
      }

      try {
        (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";
        expect(() => assertSafeTestDatabase(testDbUrl)).toThrow(/is 'production'/);
      } finally {
        (process.env as Record<string, string | undefined>).VERCEL_ENV = origVercelEnv;
      }

      try {
        (process.env as Record<string, string | undefined>).APP_ENV = "production";
        expect(() => assertSafeTestDatabase(testDbUrl)).toThrow(/is 'production'/);
      } finally {
        (process.env as Record<string, string | undefined>).APP_ENV = origAppEnv;
      }
    });

    it("throws if URL contains cloud keywords (neon.tech, aws, rds, supabase, etc.)", () => {
      const cloudUrls = [
        "postgresql://user:pass@ep-cool-123456.aws.neon.tech/testdb",
        "postgresql://user:pass@db.rds.amazonaws.com:5432/testdb",
        "postgresql://user:pass@db.supabase.co:5432/testdb",
        "postgresql://user:pass@postgres.elephantsql.com:5432/testdb",
        "postgresql://user:pass@dpg-xxx.render.com:5432/testdb",
        "postgresql://user:pass@app.fly.dev:5432/testdb",
      ];
      for (const url of cloudUrls) {
        expect(() => assertSafeTestDatabase(url)).toThrow(/remote\/cloud database/);
      }
    });

    it("throws if hostname is not in allowed local test hosts", () => {
      const forbiddenHosts = [
        "postgresql://user:pass@192.168.1.50:5432/testdb",
        "postgresql://user:pass@staging-db.internal:5432/testdb",
        "postgresql://user:pass@mycompany.com:5432/testdb",
      ];
      for (const url of forbiddenHosts) {
        expect(() => assertSafeTestDatabase(url)).toThrow(/not an allowed local test host/);
      }
    });

    it("throws if database name does not contain 'test'", () => {
      const nonTestDbs = [
        "postgresql://postgres:pass@localhost:5432/pharmatree_production",
        "postgresql://postgres:pass@127.0.0.1:5432/main",
        "postgresql://postgres:pass@postgres:5432/live",
      ];
      for (const url of nonTestDbs) {
        expect(() => assertSafeTestDatabase(url)).toThrow(/Database name must contain 'test'/);
      }
    });

    it("accepts valid local test database URLs", () => {
      const validUrls = [
        "postgresql://postgres:testpassword@127.0.0.1:5432/pharmatree_test",
        "postgresql://postgres:testpassword@localhost:5432/test_db",
        "postgresql://postgres:testpassword@postgres:5432/test",
        "postgresql://postgres:testpassword@0.0.0.0:5432/my_test_db",
        "postgresql://postgres:testpassword@[::1]:5432/test_database",
      ];
      for (const url of validUrls) {
        expect(() => assertSafeTestDatabase(url)).not.toThrow();
      }
    });
  });
  // Test Case 4: Fail-closed 503 on stopped/unreachable DB in production mode
  // Runs in all environments to prove fail-closed security invariants
  describe("Test Case 4: DB Stopped in Production Mode Returns 503 STORE_UNAVAILABLE", () => {
    let originalEnv: string | undefined;
    let originalSandbox: string | undefined;
    let originalContract: string | undefined;
    let originalChainId: string | undefined;
    let originalUpstashUrl: string | undefined;
    let originalUpstashToken: string | undefined;
    let originalPool: any;
    let unreachablePool: PgPool;

    beforeAll(() => {
      originalEnv = process.env.NODE_ENV;
      originalSandbox = process.env.DEMO_SANDBOX_ENABLED;
      originalContract = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT;
      originalChainId = process.env.NEXT_PUBLIC_CHAIN_ID;
      originalUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
      originalUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
      originalPool = neonPool;

      unreachablePool = new PgPool({
        connectionString: "postgresql://postgres:testpassword@127.0.0.1:5439/nonexistent",
        connectionTimeoutMillis: 500,
      });

      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      process.env.DEMO_SANDBOX_ENABLED = "false";
      process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
      process.env.NEXT_PUBLIC_CHAIN_ID = "11155111";
      process.env.UPSTASH_REDIS_REST_URL = "https://mock.upstash.io";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock-token";
    });

    afterAll(async () => {
      await unreachablePool.end().catch(() => {});
      (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
      if (originalSandbox) process.env.DEMO_SANDBOX_ENABLED = originalSandbox;
      else delete process.env.DEMO_SANDBOX_ENABLED;
      if (originalContract) process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = originalContract;
      if (originalChainId) process.env.NEXT_PUBLIC_CHAIN_ID = originalChainId;
      if (originalUpstashUrl) process.env.UPSTASH_REDIS_REST_URL = originalUpstashUrl;
      else delete process.env.UPSTASH_REDIS_REST_URL;
      if (originalUpstashToken) process.env.UPSTASH_REDIS_REST_TOKEN = originalUpstashToken;
      else delete process.env.UPSTASH_REDIS_REST_TOKEN;
      setMockNeonPool(originalPool);
    });

    it("should reject consumeResetNonceDb with DurableStoreUnavailable when DB is unreachable in production", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      setMockNeonPool(unreachablePool);

      await expect(
        consumeResetNonceDb("test-nonce-unreachable", 101, 11155111, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc")
      ).rejects.toThrow(DurableStoreUnavailable);
    });

    it("should reject reserveSaleConcurrencySafe with DurableStoreUnavailable when DB is unreachable in production", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      setMockNeonPool(unreachablePool);

      await expect(
        reserveSaleConcurrencySafe({
          key: "idem-unreachable-" + Date.now(),
          unitId: 101,
          quantity: 1,
          chainId: 11155111,
          contractAddress: "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc",
        })
      ).rejects.toThrow(DurableStoreUnavailable);
    });

    it("should reject recordFailedSealAttemptAtomic with DurableStoreUnavailable when DB is unreachable in production", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      setMockNeonPool(unreachablePool);

      await expect(
        recordFailedSealAttemptAtomic(11155111, "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc", 101, "hash-unreachable")
      ).rejects.toThrow(DurableStoreUnavailable);
    });

    it("should return HTTP 503 STORE_UNAVAILABLE on POST /api/pos/sell when DB is down in production", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      setMockNeonPool(unreachablePool);

      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.1",
          "x-tenant-key": TEST_TENANT_API_KEY,
          "idempotency-key": "idem-fail-closed-" + Date.now(),
        },
        body: JSON.stringify({
          unitId: 101,
          quantity: 1,
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.error).toBe("STORE_UNAVAILABLE");
      expect(data.success).toBe(false);
    });

    it("should return HTTP 503 STORE_UNAVAILABLE on POST /api/pos/seal/reset when DB is down in production", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      setMockNeonPool(unreachablePool);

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
    });
  });

  // Tests 1, 2, 3, 5: Live PostgreSQL Concurrency Suite
  // Executed against real PostgreSQL (e.g. CI service container postgres:16)
  const describeLiveDb = hasRealDb ? describe : describe.skip;
  describeLiveDb("Live PostgreSQL Concurrency, Row Locks & Schema Mutation", () => {
    const chainId = 11155111;
    const contractAddress = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";

    beforeAll(async () => {
      if (hasRealDb) {
        assertSafeTestDatabase(databaseUrl);
        const pool = initializeDatabasePool(databaseUrl);
        setMockNeonPool(pool);
        await initDbSchema();
      }
    });

    afterAll(async () => {
      if (neonPool && typeof neonPool.end === "function") {
        await neonPool.end().catch(() => {});
      }
      setMockNeonPool(null);
    });

    it("Test Case 1: 10 parallel reservations on 1 unit - exactly 1 wins (ACQUIRED) and 9 get 409 (IN_FLIGHT_CONFLICT)", async () => {
      const unitId = 101;

      // Clean test unit sales rows
      await neonPool!.query("DELETE FROM sales WHERE unit_id = $1;", [String(unitId)]);

      // Launch 10 simultaneous reservations with distinct idempotency keys
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          reserveSaleConcurrencySafe({
            key: `concurrency-test-idem-${i}-${Date.now()}-${Math.random()}`,
            unitId,
            quantity: 1,
            chainId,
            contractAddress,
            tenantId: "test-tenant",
          })
        )
      );

      const acquired = results.filter((r) => r.outcome === "ACQUIRED");
      const conflicts = results.filter((r) => r.outcome === "IN_FLIGHT_CONFLICT");

      expect(acquired.length).toBe(1);
      expect(conflicts.length).toBe(9);

      // Verify that all 9 conflicts indicate another terminal/cashier holds the lock
      for (const conflict of conflicts) {
        expect(conflict.isSameKey).toBe(false);
      }

      // Verify PostgreSQL database state: exactly 1 in-flight sale record
      const dbCheck = await neonPool!.query(
        "SELECT count(*) FROM sales WHERE unit_id = $1 AND status IN ('PENDING', 'SUBMITTED');",
        [String(unitId)]
      );
      expect(Number(dbCheck.rows[0].count)).toBe(1);

      // Cleanup
      await neonPool!.query("DELETE FROM sales WHERE unit_id = $1;", [String(unitId)]);
    });

    it("Test Case 2: 5 parallel wrong seal guesses - atomic UPSERT ensures exact counter 1..5 and tiered lockout", async () => {
      const unitId = 202;
      const clientHash = "attacker-ip-hash-555";

      // Clean test record
      await neonPool!.query(
        "DELETE FROM seal_attempts WHERE unit_id = $1 AND client_hash = $2;",
        [String(unitId), clientHash]
      );

      // Launch 5 simultaneous wrong seal attempts
      const attempts = await Promise.all([
        recordFailedSealAttemptAtomic(chainId, contractAddress, unitId, clientHash),
        recordFailedSealAttemptAtomic(chainId, contractAddress, unitId, clientHash),
        recordFailedSealAttemptAtomic(chainId, contractAddress, unitId, clientHash),
        recordFailedSealAttemptAtomic(chainId, contractAddress, unitId, clientHash),
        recordFailedSealAttemptAtomic(chainId, contractAddress, unitId, clientHash),
      ]);

      // Assert that counter returned is an exact permutation of [1, 2, 3, 4, 5]
      const failedCounts = attempts.map((a) => a.failed).sort((a, b) => a - b);
      expect(failedCounts).toEqual([1, 2, 3, 4, 5]);

      // Check lockout tier 3: 30 seconds
      const attempt3 = attempts.find((a) => a.failed === 3);
      expect(attempt3).toBeDefined();
      expect(attempt3!.locked).toBe(true);
      expect(attempt3!.lockedUntil).not.toBeNull();
      const diffSecs3 = (new Date(attempt3!.lockedUntil!).getTime() - Date.now()) / 1000;
      expect(diffSecs3).toBeGreaterThan(15);
      expect(diffSecs3).toBeLessThan(45);

      // Check lockout tier 4: 2 minutes
      const attempt4 = attempts.find((a) => a.failed === 4);
      expect(attempt4).toBeDefined();
      expect(attempt4!.locked).toBe(true);
      expect(attempt4!.lockedUntil).not.toBeNull();
      const diffSecs4 = (new Date(attempt4!.lockedUntil!).getTime() - Date.now()) / 1000;
      expect(diffSecs4).toBeGreaterThan(90);
      expect(diffSecs4).toBeLessThan(150);

      // Check lockout tier 5: 24 hours
      const attempt5 = attempts.find((a) => a.failed === 5);
      expect(attempt5).toBeDefined();
      expect(attempt5!.locked).toBe(true);
      expect(attempt5!.lockedUntil).not.toBeNull();
      const diffHours5 = (new Date(attempt5!.lockedUntil!).getTime() - Date.now()) / (1000 * 60 * 60);
      expect(diffHours5).toBeGreaterThan(23.5);
      expect(diffHours5).toBeLessThan(24.5);

      // Verify PostgreSQL row
      const dbRow = await neonPool!.query(
        "SELECT failed, locked_until FROM seal_attempts WHERE unit_id = $1 AND client_hash = $2;",
        [String(unitId), clientHash]
      );
      expect(Number(dbRow.rows[0].failed)).toBe(5);

      // Cleanup
      await neonPool!.query(
        "DELETE FROM seal_attempts WHERE unit_id = $1 AND client_hash = $2;",
        [String(unitId), clientHash]
      );
    });

    it("Test Case 3: Single-use reset nonce under parallel calls - exactly 1 wins and 9 rejected", async () => {
      const nonce = "nonce-single-use-parallel-" + Date.now();
      const unitId = 303;

      // Clean test record
      await neonPool!.query("DELETE FROM used_reset_nonces WHERE nonce = $1;", [nonce]);

      // Launch 10 simultaneous calls to consume the same nonce
      const nonceResults = await Promise.all(
        Array.from({ length: 10 }, () =>
          consumeResetNonceDb(nonce, unitId, chainId, contractAddress)
        )
      );

      const successes = nonceResults.filter((r) => r.success === true);
      const failures = nonceResults.filter((r) => r.success === false && r.error === "NONCE_ALREADY_USED");

      expect(successes.length).toBe(1);
      expect(failures.length).toBe(9);

      // Direct SQL assertion: exactly 1 nonce row exists in used_reset_nonces
      const nonceDb = await neonPool!.query(
        "SELECT count(*) FROM used_reset_nonces WHERE nonce = $1;",
        [nonce]
      );
      expect(Number(nonceDb.rows[0].count)).toBe(1);

      // Cleanup
      await neonPool!.query("DELETE FROM used_reset_nonces WHERE nonce = $1;", [nonce]);
    });

    it("Test Case 5: Mutation test - dropping one_inflight_sale_per_unit index fails concurrency, restoring it succeeds", async () => {
      const unitId = 999;

      // 0. Safety Guard: strictly verify database is local test database before mutating schema
      assertSafeTestDatabase(databaseUrl);

      // 1. Drop the partial unique index
      await neonPool!.query("DROP INDEX IF EXISTS one_inflight_sale_per_unit;");

      // 2. Clear previous sales for unit 999
      await neonPool!.query("DELETE FROM sales WHERE unit_id = $1;", [String(unitId)]);

      // 3. Launch 5 simultaneous reservations on unit 999 without the index
      const resultsWithoutIndex = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          reserveSaleConcurrencySafe({
            key: `mutation-noindex-${i}-${Date.now()}-${Math.random()}`,
            unitId,
            quantity: 1,
            chainId,
            contractAddress,
            tenantId: "test-tenant",
          })
        )
      );

      // 4. Assert that without the partial unique index, the concurrency invariant FAILS (multiple ACQUIRED)
      const acquiredWithoutIndex = resultsWithoutIndex.filter((r) => r.outcome === "ACQUIRED").length;
      expect(acquiredWithoutIndex).toBeGreaterThan(1);

      // 5. Clear duplicate sales from the mutation test BEFORE restoring the unique index
      await neonPool!.query("DELETE FROM sales WHERE unit_id = $1;", [String(unitId)]);

      // 6. Restore the partial unique index
      await neonPool!.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS one_inflight_sale_per_unit 
        ON sales (chain_id, contract_address, unit_id) 
        WHERE status IN ('PENDING', 'SUBMITTED');
      `);

      // 7. Launch 5 simultaneous reservations with restored index
      const resultsWithIndex = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          reserveSaleConcurrencySafe({
            key: `mutation-restored-${i}-${Date.now()}-${Math.random()}`,
            unitId,
            quantity: 1,
            chainId,
            contractAddress,
            tenantId: "test-tenant",
          })
        )
      );

      // 8. Assert that with the index restored, exactly 1 wins and 4 conflict
      const acquiredWithIndex = resultsWithIndex.filter((r) => r.outcome === "ACQUIRED").length;
      const conflictsWithIndex = resultsWithIndex.filter((r) => r.outcome === "IN_FLIGHT_CONFLICT").length;
      expect(acquiredWithIndex).toBe(1);
      expect(conflictsWithIndex).toBe(4);

      // Cleanup
      await neonPool!.query("DELETE FROM sales WHERE unit_id = $1;", [String(unitId)]);
    });
  });
});
