import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as posVerifyPost } from "@/app/api/pos/verify/route";
import { POST as issueSealPost } from "@/app/api/units/issue-seal/route";
import { setMockNeonPool, getSealRecord } from "@/lib/db";
import { registerTenantInMemory, hashApiKey, resetTenantQuotaMemory } from "@/lib/tenantAuth";
import { resetRateLimitStore } from "@/lib/rateLimit";
import { ethers } from "ethers";

const VALID_SERIAL_500 = "CD360DWJZHAXPCNRDVF7";
const VALID_SERIAL_HASH_500 = ethers.keccak256(ethers.toUtf8Bytes(VALID_SERIAL_500));

const VALID_SERIAL_501 = "INTRANSIT501SERIALXX";
const VALID_SERIAL_HASH_501 = ethers.keccak256(ethers.toUtf8Bytes(VALID_SERIAL_501));

const VALID_SERIAL_502 = "SOLDSPEC502SERIALXX";
const VALID_SERIAL_HASH_502 = ethers.keccak256(ethers.toUtf8Bytes(VALID_SERIAL_502));

const VALID_SERIAL_503 = "QUARANT503SERIALXX";
const VALID_SERIAL_HASH_503 = ethers.keccak256(ethers.toUtf8Bytes(VALID_SERIAL_503));

const CONTRACT_A = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
const CONTRACT_B = "0x1111111111111111111111111111111111111111";

const mfrWallet = ethers.Wallet.createRandom();
const ownerWallet = ethers.Wallet.createRandom();

const MANUFACTURER_ADDR = mfrWallet.address;
const OWNER_ADDR = ownerWallet.address;

let mockUnitsOnChain: Record<string | number, any> = {};

async function createSignedIssuePayload(
  unitId: number | string,
  wallet: any,
  overrides: Record<string, any> = {}
) {
  const chainId = overrides.chainId ?? 11155111;
  const contractAddress = (overrides.contractAddress ?? CONTRACT_A).toLowerCase();
  const serialHash = overrides.serialHash ?? VALID_SERIAL_HASH_500;
  const nonce = overrides.nonce ?? ethers.hexlify(ethers.randomBytes(32));
  const deadline = overrides.deadline ?? (Math.floor(Date.now() / 1000) + 300);

  const domain = {
    name: "PharmaTree",
    version: "2",
    chainId,
    verifyingContract: contractAddress,
  };
  const types = {
    IssueSeal: [
      { name: "unitId", type: "uint256" },
      { name: "serialHash", type: "bytes32" },
      { name: "nonce", type: "bytes32" },
      { name: "deadline", type: "uint256" },
    ],
  };
  const value = {
    unitId: BigInt(unitId),
    serialHash,
    nonce,
    deadline,
  };

  const signature = overrides.signature !== undefined
    ? overrides.signature
    : await wallet.signTypedData(domain, types, value);

  return {
    unitId,
    serialHash,
    chainId,
    contractAddress,
    callerAddress: overrides.callerAddress ?? wallet.address,
    signature,
    nonce,
    deadline,
  };
}

vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: (target: string, runner?: any) => {
      return {
        target,
        runner,
        unitCounter: () => Promise.resolve(BigInt(1000)),
        recalledRoots: (rootId: number) => {
          if (rootId === 99) return Promise.resolve(true);
          return Promise.resolve(false);
        },
        unitBySerialHash: (hash: string) => {
          for (const [id, u] of Object.entries(mockUnitsOnChain)) {
            if (u.serialHash && u.serialHash.toLowerCase() === hash.toLowerCase()) {
              return Promise.resolve(BigInt(id));
            }
          }
          return Promise.resolve(BigInt(0));
        },
        getUnitDetails: (unitId: number | bigint | string) => {
          const idStr = String(unitId);
          const u = mockUnitsOnChain[idStr];
          if (!u) {
            const err: any = new Error(`execution reverted: Unit does not exist: #${idStr}`);
            err.shortMessage = "Unit does not exist";
            return Promise.reject(err);
          }
          return Promise.resolve({
            parentId: BigInt(u.parentId ?? 0),
            rootId: BigInt(u.rootId ?? idStr),
            level: BigInt(u.level ?? 4),
            quantity: BigInt(u.quantity ?? 1),
            manufacturer: u.manufacturer ?? MANUFACTURER_ADDR,
            currentOwner: u.currentOwner ?? OWNER_ADDR,
            pendingReceiver: u.pendingReceiver ?? ethers.ZeroAddress,
            metadata: u.metadata ?? "Test Drug Amoxicillin 500mg",
            status: u.status ?? 0,
            serialHash: u.serialHash ?? VALID_SERIAL_HASH_500,
            expiry: u.expiry ?? Math.floor(Date.now() / 1000) + 86400 * 365,
          });
        },
      } as unknown as ethers.Contract;
    },
  };
});

describe("Adversarial Challenger M1.15: Verification Decoupling & Seal Issuance Auth", () => {
  const originalEnv = { ...process.env };
  const TEST_TENANT_KEY = "pt_live_challenger_key_secret_2026";
  let inMemoryDbSeals: Record<string, any> = {};
  const inMemoryUsedNonces: Set<string> = new Set();

  const mockDbPool: any = {
    query: vi.fn(async (sql: string, params: any[]) => {
      const cleanSql = sql.replace(/\s+/g, " ").trim();

      // Used nonces table
      if (cleanSql.includes("INSERT INTO used_reset_nonces")) {
        const chainId = Number(params[0]);
        const contract = String(params[1]).toLowerCase();
        const nonce = String(params[2]);
        const nonceKey = `${chainId}:${contract}:${nonce}`;
        if (inMemoryUsedNonces.has(nonceKey)) {
          return { rows: [], rowCount: 0 };
        }
        inMemoryUsedNonces.add(nonceKey);
        return { rows: [{ nonce }], rowCount: 1 };
      }

      // Scans table
      if (cleanSql.includes("INSERT INTO scans")) {
        return {
          rows: [{ scan_count: 1, first_scan: Math.floor(Date.now() / 1000), last_scan: Math.floor(Date.now() / 1000) }],
          rowCount: 1,
        };
      }
      if (cleanSql.includes("INSERT INTO scan_logs")) {
        return { rows: [{ scan_date: new Date().toISOString() }], rowCount: 1 };
      }

      // SELECT getSealRecord
      if (cleanSql.includes("SELECT unit_id, verifier, scheme, state")) {
        const unitId = String(params[0]);
        const contract = String(params[1]).toLowerCase();
        const chainId = Number(params[2]);
        const compositeKey = `${chainId}:${contract}:${unitId}`;
        const record = inMemoryDbSeals[compositeKey];
        if (record) {
          return {
            rows: [{
              unit_id: record.unitId,
              verifier: record.verifier,
              scheme: record.scheme,
              state: record.state,
              failed_attempts: record.failedAttempts,
              locked_until: record.lockedUntil || null,
              consumed_at: record.consumedAt || null,
              chain_id: record.chainId,
              contract_address: record.contractAddress,
              serial_hash: record.serialHash,
            }],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }

      // INSERT upsertSealRecord
      if (cleanSql.includes("INSERT INTO seal_secrets")) {
        const unitId = String(params[0]);
        const chainId = Number(params[1]);
        const contract = String(params[2]).toLowerCase();
        const compositeKey = `${chainId}:${contract}:${unitId}`;
        const existing = inMemoryDbSeals[compositeKey];
        const newState = params[6];
        if (existing && existing.state === "active" && newState === "active") {
          return { rows: [], rowCount: 0 };
        }
        inMemoryDbSeals[compositeKey] = {
          unitId,
          chainId,
          contractAddress: contract,
          serialHash: params[3],
          verifier: params[4],
          scheme: params[5],
          state: params[6],
          failedAttempts: params[7],
          lockedUntil: params[8],
          consumedAt: params[9],
        };
        return { rows: [], rowCount: 1 };
      }

      // Seal attempts
      if (cleanSql.includes("INSERT INTO seal_attempts")) {
        return { rows: [{ failed: 1, locked_until: null }], rowCount: 1 };
      }
      if (cleanSql.includes("SELECT failed, locked_until")) {
        return { rows: [], rowCount: 0 };
      }

      return { rows: [], rowCount: 0 };
    }),
  };

  const failingPool: any = {
    query: vi.fn().mockRejectedValue(new Error("FATAL: Neon connection terminated abruptly (simulated 100% DB outage)")),
    connect: vi.fn().mockRejectedValue(new Error("FATAL: Neon connection terminated abruptly (simulated 100% DB outage)")),
  };

  beforeEach(() => {
    inMemoryDbSeals = {};
    inMemoryUsedNonces.clear();
    mockUnitsOnChain = {};
    resetRateLimitStore();
    resetTenantQuotaMemory();

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";
    process.env.DEMO_SANDBOX_ENABLED = "false";
    process.env.NEXT_PUBLIC_CHAIN_ID = "11155111";
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = CONTRACT_A;
    process.env.SEAL_PEPPER = "adversarial-test-pepper-1234567890";

    registerTenantInMemory({
      id: "tenant-enterprise-main",
      name: "Enterprise Pharma Corp",
      apiKeyHash: hashApiKey(TEST_TENANT_KEY),
      tier: "enterprise",
      dailyQuota: 50000,
      allowedVendors: ["*"],
      status: "active",
    });

    // Seed unit #1: Active stock on Sepolia (legacy threshold unit <= 14)
    mockUnitsOnChain["1"] = {
      parentId: 0,
      rootId: 1,
      level: 4,
      quantity: 1,
      manufacturer: MANUFACTURER_ADDR,
      currentOwner: OWNER_ADDR,
      pendingReceiver: ethers.ZeroAddress,
      status: 0, // Active
      serialHash: VALID_SERIAL_HASH_500,
      expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
    };
    mockUnitsOnChain["500"] = { ...mockUnitsOnChain["1"], rootId: 500 };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    setMockNeonPool(null);
    resetRateLimitStore();
    resetTenantQuotaMemory();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // DOMAIN 1: On-Chain Verification Decoupling & DB Outage Resilience
  // =========================================================================
  describe("Domain 1: On-Chain Verification Decoupling", () => {
    it("1.1 should return HTTP 200 with authentic: true, dispensable: true and sealStoreDegraded: true under 100% database outage", async () => {
      setMockNeonPool(failingPool);

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.101",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          serial: VALID_SERIAL_500,
          vendorAddress: OWNER_ADDR,
        }),
      });

      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.authentic).toBe(true);
      expect(body.dispensable).toBe(true);
      expect(body.canDispense).toBe(true);
      expect(body.sealStoreDegraded).toBe(true);
      expect(body.tamperSealStatus).toBe("unavailable");
      expect(body.tiers.tier1_registered).toBe(true);
      expect(body.tiers.tier2_unsold).toBe(true);
      expect(body.tiers.tier3_custodyMatch).toBe(true);
      expect(body.tiers.tier4_integrity).toBe(true);
    });

    it("1.2 should return HTTP 200 with authentic: true when Neon pool is null (completely unconfigured in production)", async () => {
      setMockNeonPool(null);

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.102",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          serial: VALID_SERIAL_500,
          vendorAddress: OWNER_ADDR,
        }),
      });

      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.authentic).toBe(true);
      expect(body.dispensable).toBe(true);
      expect(body.sealStoreDegraded).toBe(true);
      expect(body.tamperSealStatus).toBe("unavailable");
    });

    it("1.3 should return null from getSealRecord when 0 rows are returned without throwing DurableStoreUnavailable", async () => {
      setMockNeonPool(mockDbPool); // Pool returns 0 rows for unsealed unit
      const rec = await getSealRecord("1", CONTRACT_A, 11155111);
      expect(rec).toBeNull();
    });

    it("1.4 should return HTTP 200 with authentic: true, dispensable: true when seal record is missing from database", async () => {
      setMockNeonPool(mockDbPool); // DB is healthy, but 0 seal rows

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.103",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          serial: VALID_SERIAL_500,
          vendorAddress: OWNER_ADDR,
        }),
      });

      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.authentic).toBe(true);
      expect(body.dispensable).toBe(true);
      expect(body.tamperSealStatus).toBe("not_provisioned");
      expect(body.sealProvisioned).toBe(false);
      expect(body.sealStoreDegraded).toBeUndefined(); // Store was reachable
    });

    it("1.5 should evaluate In-Transit (status 1) correctly under database outage (authentic: true, dispensable: false)", async () => {
      setMockNeonPool(failingPool);
      mockUnitsOnChain["9"] = {
        ...mockUnitsOnChain["500"],
        rootId: 9,
        status: 1, // IN_TRANSIT
        serialHash: VALID_SERIAL_HASH_501,
        pendingReceiver: "0x2222222222222222222222222222222222222222",
      };

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.104",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 9,
          serial: VALID_SERIAL_501,
          vendorAddress: OWNER_ADDR,
        }),
      });

      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.authentic).toBe(true);
      expect(body.dispensable).toBe(false);
      expect(body.canDispense).toBe(false);
      expect(body.blockReason).toBe("IN_TRANSIT_PENDING_ACCEPTANCE");
      expect(body.sealStoreDegraded).toBe(true);
    });

    it("1.6 should evaluate Sold (status 2) correctly under database outage (authentic: false, dispensable: false)", async () => {
      setMockNeonPool(failingPool);
      mockUnitsOnChain["2"] = {
        ...mockUnitsOnChain["500"],
        rootId: 2,
        status: 2, // ALREADY_SOLD
        serialHash: VALID_SERIAL_HASH_502,
      };

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.105",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 2,
          serial: VALID_SERIAL_502,
          vendorAddress: OWNER_ADDR,
        }),
      });

      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.authentic).toBe(false);
      expect(body.dispensable).toBe(false);
      expect(body.blockReason).toBe("ALREADY_SOLD_REPLAY");
      expect(body.reason).toBe("ALREADY_SOLD_REPLAY");
    });

    it("1.7 should evaluate Quarantined (status 3) correctly under database outage (authentic: false, dispensable: false)", async () => {
      setMockNeonPool(failingPool);
      mockUnitsOnChain["3"] = {
        ...mockUnitsOnChain["500"],
        rootId: 3,
        status: 3, // REJECTED_QUARANTINE
        serialHash: VALID_SERIAL_HASH_503,
      };

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.106",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 3,
          serial: VALID_SERIAL_503,
          vendorAddress: OWNER_ADDR,
        }),
      });

      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.authentic).toBe(false);
      expect(body.dispensable).toBe(false);
      expect(body.blockReason).toBe("REJECTED_QUARANTINE");
      expect(body.reason).toBe("REJECTED_TRANSIT");
    });
  });

  // =========================================================================
  // DOMAIN 2: Seal Issuance Authorization & Multi-Contract Table Key
  // =========================================================================
  describe("Domain 2: Seal Issuance Authorization & Multi-Contract Isolation", () => {
    it("2.1 should reject seal issuance with 400 INVALID_PARAMETERS when EIP-712 signature is missing", async () => {
      setMockNeonPool(mockDbPool);

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.110",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 500,
          serialHash: VALID_SERIAL_HASH_500,
          callerAddress: MANUFACTURER_ADDR,
        }),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("INVALID_PARAMETERS");
    });

    it("2.2 should reject seal issuance with 403 FORBIDDEN when signed by non-manufacturer (e.g. distributor/owner)", async () => {
      setMockNeonPool(mockDbPool);

      // Signed by current owner (distributor), NOT genesis manufacturer!
      const signedPayload = await createSignedIssuePayload(500, ownerWallet, {
        callerAddress: OWNER_ADDR,
      });

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.110",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("FORBIDDEN");
      expect(body.message).toContain("Only the genesis unit manufacturer can authorize seal issuance");
    });

    it("2.3 should reject seal issuance with 403 FORBIDDEN when tenant vendor restriction excludes manufacturer", async () => {
      setMockNeonPool(mockDbPool);

      registerTenantInMemory({
        id: "tenant-vendor-restricted",
        name: "Restricted Distributor",
        apiKeyHash: hashApiKey("restricted_api_key_777"),
        tier: "standard",
        dailyQuota: 100,
        allowedVendors: ["0x2222222222222222222222222222222222222222"],
        status: "active",
      });

      const signedPayload = await createSignedIssuePayload(500, mfrWallet);

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.111",
          "x-tenant-key": "restricted_api_key_777",
        },
        body: JSON.stringify(signedPayload),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("FORBIDDEN");
    });

    it("2.4 should reject seal issuance with 400 SERIAL_HASH_MISMATCH when serialHash does not match on-chain unit", async () => {
      setMockNeonPool(mockDbPool);
      const mismatchedHash = ethers.keccak256(ethers.toUtf8Bytes("ATTACKER_MISMATCHED_SERIAL_STRING"));

      const signedPayload = await createSignedIssuePayload(500, mfrWallet, {
        serialHash: mismatchedHash,
      });

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.112",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("SERIAL_HASH_MISMATCH");
    });

    it("2.5 should reject seal issuance with 400 INVALID_SERIAL_HASH on malformed hex strings", async () => {
      setMockNeonPool(mockDbPool);

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.113",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 500,
          serialHash: "0x1234abcd_not_64_hex_chars",
          nonce: "0x1111",
          deadline: Math.floor(Date.now() / 1000) + 300,
          signature: "0x2222",
        }),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("INVALID_SERIAL_HASH");
    });

    it("2.6 should reject seal issuance with 400 ALREADY_SOLD for units with status 2", async () => {
      setMockNeonPool(mockDbPool);
      mockUnitsOnChain["504"] = {
        ...mockUnitsOnChain["500"],
        status: 2, // ALREADY_SOLD
      };

      const signedPayload = await createSignedIssuePayload(504, mfrWallet);

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.114",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("ALREADY_SOLD");
    });

    it("2.7 should reject seal issuance with 400 REJECTED_QUARANTINE for units with status 3", async () => {
      setMockNeonPool(mockDbPool);
      mockUnitsOnChain["505"] = {
        ...mockUnitsOnChain["500"],
        status: 3, // REJECTED_QUARANTINE
      };

      const signedPayload = await createSignedIssuePayload(505, mfrWallet);

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.115",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("REJECTED_QUARANTINE");
    });

    it("2.8 should reject seal issuance with 404 UNIT_NOT_FOUND when unit does not exist on-chain", async () => {
      setMockNeonPool(mockDbPool);

      const signedPayload = await createSignedIssuePayload(8888, mfrWallet);

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.116",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("UNIT_NOT_FOUND");
    });

    it("2.9 should reject seal issuance with 401 EXPIRED_SIGNATURE when deadline is in the past", async () => {
      setMockNeonPool(mockDbPool);

      const pastDeadline = Math.floor(Date.now() / 1000) - 60; // Expired 1 min ago
      const signedPayload = await createSignedIssuePayload(500, mfrWallet, {
        deadline: pastDeadline,
      });

      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.117",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload),
      });

      const res = await issueSealPost(req);
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("EXPIRED_SIGNATURE");
    });

    it("2.10 should reject seal issuance with 409 REPLAYED_SIGNATURE when nonce is reused", async () => {
      setMockNeonPool(mockDbPool);

      const sharedNonce = ethers.hexlify(ethers.randomBytes(32));
      const signedPayload1 = await createSignedIssuePayload(500, mfrWallet, { nonce: sharedNonce });

      // First use: success 201
      const req1 = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.118",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload1),
      });
      const res1 = await issueSealPost(req1);
      expect(res1.status).toBe(201);

      // Replay attempt with same nonce on different unit 506
      mockUnitsOnChain["506"] = { ...mockUnitsOnChain["500"] };
      const signedPayload2 = await createSignedIssuePayload(506, mfrWallet, { nonce: sharedNonce });

      const req2 = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.118",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload2),
      });
      const res2 = await issueSealPost(req2);
      expect(res2.status).toBe(409);
      const body2 = await res2.json();
      expect(body2.error).toBe("REPLAYED_SIGNATURE");
    });

    it("2.11 should enforce single-use idempotency 409 Conflict on existing active seal", async () => {
      setMockNeonPool(mockDbPool);

      mockUnitsOnChain["507"] = { ...mockUnitsOnChain["500"] };
      const signedPayload1 = await createSignedIssuePayload(507, mfrWallet);

      // First issuance: should succeed with 201
      const req1 = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.119",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload1),
      });

      const res1 = await issueSealPost(req1);
      expect(res1.status).toBe(201);
      const body1 = await res1.json();
      expect(body1.success).toBe(true);
      expect(body1.secret).toBeDefined();

      // Second issuance for same unit 507 with new nonce: MUST return 409 Conflict ALREADY_ISSUED
      const signedPayload2 = await createSignedIssuePayload(507, mfrWallet);
      const req2 = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.119",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayload2),
      });

      const res2 = await issueSealPost(req2);
      expect(res2.status).toBe(409);
      const body2 = await res2.json();
      expect(body2.success).toBe(false);
      expect(body2.error).toBe("ALREADY_ISSUED");
      expect(body2.secret).toBeUndefined(); // Zero secret leakage
    });

    it("2.12 should allow same unitId across different contract addresses via composite key (chain_id, contract_address, unit_id)", async () => {
      setMockNeonPool(mockDbPool);

      mockUnitsOnChain["508"] = { ...mockUnitsOnChain["500"] };

      // Issuance on CONTRACT_A
      const signedPayloadA = await createSignedIssuePayload(508, mfrWallet, { contractAddress: CONTRACT_A });
      const reqContractA = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.120",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayloadA),
      });

      const resA = await issueSealPost(reqContractA);
      expect(resA.status).toBe(201);

      // Issuance for same unitId 508 on CONTRACT_B: MUST succeed with 201 without collision!
      const signedPayloadB = await createSignedIssuePayload(508, mfrWallet, { contractAddress: CONTRACT_B });
      const reqContractB = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.121",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify(signedPayloadB),
      });

      const resB = await issueSealPost(reqContractB);
      expect(resB.status).toBe(201);

      // Verify both composite records coexist in DB
      const sealA = await getSealRecord("508", CONTRACT_A, 11155111);
      const sealB = await getSealRecord("508", CONTRACT_B, 11155111);

      expect(sealA).not.toBeNull();
      expect(sealB).not.toBeNull();
      expect(sealA?.contractAddress?.toLowerCase()).toBe(CONTRACT_A.toLowerCase());
      expect(sealB?.contractAddress?.toLowerCase()).toBe(CONTRACT_B.toLowerCase());
    });
  });
});
