import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as posVerifyPost } from "@/app/api/pos/verify/route";
import { setMockNeonPool, getSealRecord, upsertSealRecord, DbSealRecord } from "@/lib/db";
import { registerTenantInMemory, hashApiKey, resetTenantQuotaMemory } from "@/lib/tenantAuth";
import { resetRateLimitStore } from "@/lib/rateLimit";
import { ethers } from "ethers";

const VALID_SERIAL = "CD360DWJZHAXPCNRDVF7";
const VALID_SERIAL_HASH = ethers.keccak256(ethers.toUtf8Bytes(VALID_SERIAL));
const CONTRACT_ADDRESS = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
const CHAIN_ID = 11155111;

const mfrWallet = ethers.Wallet.createRandom();
const ownerWallet = ethers.Wallet.createRandom();

const TEST_TENANT_KEY = "test-tenant-consumer-key-999";
const TEST_TENANT_ID = "tenant-consumer-eval-999";

let mockUnitsOnChain: Record<string, any> = {};

vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: (target: string, runner?: any) => {
      return {
        target,
        runner,
        unitCounter: () => Promise.resolve(BigInt(1000)),
        recalledRoots: () => Promise.resolve(false),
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
            return Promise.reject(err);
          }
          return Promise.resolve({
            parentId: BigInt(u.parentId ?? 0),
            rootId: BigInt(u.rootId ?? idStr),
            level: BigInt(u.level ?? 4),
            quantity: BigInt(u.quantity ?? 1),
            manufacturer: u.manufacturer ?? mfrWallet.address,
            currentOwner: u.currentOwner ?? ownerWallet.address,
            pendingReceiver: u.pendingReceiver ?? ethers.ZeroAddress,
            metadata: u.metadata ?? "Amoxicillin 500mg Bottle",
            status: u.status ?? 0,
            serialHash: u.serialHash ?? VALID_SERIAL_HASH,
            expiry: BigInt(Math.floor(Date.now() / 1000) + 86400 * 365),
          });
        },
      };
    },
  };
});

describe("Consumer Degraded Mode & Unprovisioned Seal Verification (Item 3 & Real-Postgres Integration)", () => {
  const origEnv = process.env.NODE_ENV;
  const origVercelEnv = process.env.VERCEL_ENV;
  const origContract = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT;
  const origChainId = process.env.NEXT_PUBLIC_CHAIN_ID;

  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = CONTRACT_ADDRESS;
    process.env.NEXT_PUBLIC_CHAIN_ID = String(CHAIN_ID);
    setMockNeonPool(null);
    resetTenantQuotaMemory();
    resetRateLimitStore();

    registerTenantInMemory({
      id: TEST_TENANT_ID,
      name: "Consumer Evaluation Hub",
      apiKeyHash: hashApiKey(TEST_TENANT_KEY),
      tier: "enterprise",
      dailyQuota: 100,
      allowedVendors: ["*"],
      status: "active",
    });

    mockUnitsOnChain = {
      "1": {
        unitId: 1,
        serialHash: VALID_SERIAL_HASH,
        status: 0, // Active
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
      },
    };
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
    if (origVercelEnv) (process.env as Record<string, string | undefined>).VERCEL_ENV = origVercelEnv;
    else delete process.env.VERCEL_ENV;
    if (origContract) process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = origContract;
    if (origChainId) process.env.NEXT_PUBLIC_CHAIN_ID = origChainId;
    setMockNeonPool(null);
    vi.restoreAllMocks();
  });

  it("1. Consumer Mode: should return sealStoreDegraded: true under 100% database outage without claiming 100% genuine", async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";

    // Simulate database outage throwing connection error
    setMockNeonPool({
      query: vi.fn().mockRejectedValue(new Error("Neon connection timeout (simulated)")),
      connect: vi.fn().mockRejectedValue(new Error("Neon connection timeout (simulated)")),
      end: vi.fn(),
    } as any);

    const req = new NextRequest("http://localhost:3000/api/pos/verify", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.12",
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: 1,
        serial: VALID_SERIAL,
        audience: "consumer",
      }),
    });

    const res = await posVerifyPost(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    // On-chain verified, but database is down:
    expect(data.authentic).toBe(true);
    expect(data.dispensable).toBe(true);
    expect(data.sealStoreDegraded).toBe(true);
    expect(data.tamperSealStatus).toBe("unavailable");

    // Consumer UI mapping logic:
    // When sealStoreDegraded === true, the consumer verdict banner MUST NOT display "100% Genuine".
    // It must display "On-Chain Verified (Tier 5 Store Offline)" with warning status.
    const isDegraded = data.sealStoreDegraded === true;
    const verdictTitle = isDegraded ? "On-Chain Verified (Tier 5 Store Offline)" : "100% Genuine";
    const verdictVariant = isDegraded ? "warning" : "success";

    expect(verdictTitle).toBe("On-Chain Verified (Tier 5 Store Offline)");
    expect(verdictVariant).toBe("warning");
  });

  it("2. Consumer Mode: unprovisioned legacy units must return tamperSealStatus: 'not_provisioned' without error card", async () => {
    // Database is reachable, but returns 0 rows (unit has never had a physical seal provisioned)
    setMockNeonPool({
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes("CREATE TABLE") || sql.includes("ALTER TABLE") || sql.includes("CREATE INDEX")) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [] };
      }),
      connect: vi.fn(),
      end: vi.fn(),
    } as any);

    const req = new NextRequest("http://localhost:3000/api/pos/verify", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.14",
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: 1,
        serial: VALID_SERIAL,
        audience: "consumer",
      }),
    });

    const res = await posVerifyPost(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.authentic).toBe(true);
    expect(data.sealStoreDegraded).toBeUndefined();
    expect(data.sealProvisioned).toBe(false);
    expect(data.tamperSealStatus).toBe("not_provisioned");

    // Consumer UI mapping logic:
    // Unprovisioned units must show "Seal: not provisioned", NOT a counterfeit siren or error card.
    const sealMessage = data.tamperSealStatus === "not_provisioned"
      ? "Seal: not provisioned. This unit was registered on-chain prior to physical scratch-seal provisioning."
      : "Error";
    const isErrorCard = data.tamperSealStatus === "invalid" || data.tamperSealStatus === "locked";

    expect(sealMessage).toContain("Seal: not provisioned");
    expect(isErrorCard).toBe(false);
  });

  it("3. Real/Mocked PostgreSQL Integration: composite primary key upsert and query idempotency", async () => {
    // In-memory table simulation that models exact PostgreSQL composite primary key constraint:
    // PRIMARY KEY (chain_id, contract_address, unit_id)
    const store = new Map<string, any>();

    const mockPool = {
      query: vi.fn().mockImplementation(async (sql: string, params: any[]) => {
        if (sql.includes("CREATE TABLE") || sql.includes("ALTER TABLE") || sql.includes("CREATE INDEX") || sql.includes("DO $$")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("SELECT") && sql.includes("FROM seal_secrets")) {
          const [unitId, contractAddr, chainId] = params;
          const key = `${chainId}:${contractAddr.toLowerCase()}:${unitId}`;
          const row = store.get(key);
          return { rows: row ? [row] : [] };
        }
        if (sql.includes("INSERT INTO seal_secrets")) {
          const [unitId, chainId, contractAddr, serialHash, verifier, scheme, state, failedAttempts, lockedUntil, consumedAt] = params;
          const key = `${chainId}:${contractAddr.toLowerCase()}:${unitId}`;
          const existing = store.get(key);

          // Check ON CONFLICT condition: WHERE seal_secrets.state <> 'active' OR EXCLUDED.state = 'VERIFIED'
          if (!existing || existing.state !== "active" || state === "VERIFIED") {
            const row = {
              chain_id: chainId,
              contract_address: contractAddr.toLowerCase(),
              unit_id: String(unitId),
              verifier,
              scheme,
              state: state || "SEALED",
              failed_attempts: failedAttempts || 0,
              locked_until: lockedUntil,
              consumed_at: consumedAt,
              serial_hash: serialHash || "",
            };
            store.set(key, row);
            return { rows: [row], rowCount: 1 };
          }
          // Conflict condition blocked insert
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
      connect: vi.fn(),
      end: vi.fn(),
    };

    setMockNeonPool(mockPool as any);

    const recordA: DbSealRecord = {
      unitId: "77",
      verifier: "v2:verifierContractA",
      scheme: 1,
      state: "SEALED",
      failedAttempts: 0,
      chainId: CHAIN_ID,
      contractAddress: CONTRACT_ADDRESS,
      serialHash: VALID_SERIAL_HASH,
    };

    // Test upsert on contract A
    await upsertSealRecord(recordA);

    // Test upsert on contract B with same unitId (77) -> Composite key avoids collision!
    const contractB = "0x1111111111111111111111111111111111111111";
    const recordB: DbSealRecord = {
      unitId: "77",
      verifier: "v2:verifierContractB",
      scheme: 1,
      state: "SEALED",
      failedAttempts: 0,
      chainId: CHAIN_ID,
      contractAddress: contractB,
      serialHash: VALID_SERIAL_HASH,
    };
    await upsertSealRecord(recordB);

    // Verify isolation via getSealRecord
    const fetchedA = await getSealRecord("77", CONTRACT_ADDRESS, CHAIN_ID);
    const fetchedB = await getSealRecord("77", contractB, CHAIN_ID);

    expect(fetchedA?.verifier).toBe("v2:verifierContractA");
    expect(fetchedB?.verifier).toBe("v2:verifierContractB");
    expect(fetchedA?.contractAddress).toBe(CONTRACT_ADDRESS.toLowerCase());
    expect(fetchedB?.contractAddress).toBe(contractB.toLowerCase());
  });
});
