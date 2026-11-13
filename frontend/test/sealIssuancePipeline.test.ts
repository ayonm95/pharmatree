import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as issueSealPost, GET as issueSealGet } from "@/app/api/units/issue-seal/route";
import { POST as posVerifyPost } from "@/app/api/pos/verify/route";
import { GET as healthGet } from "@/app/api/health/route";
import { setMockNeonPool } from "@/lib/db";
import { registerTenantInMemory, hashApiKey, resetTenantQuotaMemory } from "@/lib/tenantAuth";
import { resetRateLimitStore } from "@/lib/rateLimit";
import { generateClientSerial, CROCKFORD_ALPHABET } from "@/lib/serial";
import { saveKnownSerial, getKnownSerial, getAllKnownSerials } from "@/lib/clientUnits";
import { computeSealVerifier } from "@/lib/sealVerifier";
import { ethers } from "ethers";

const TEST_SERIAL = "CD360DWJZHAXPCNRDVF7";
const TEST_SERIAL_HASH = ethers.keccak256(ethers.toUtf8Bytes(TEST_SERIAL));

const mfrWallet = ethers.Wallet.createRandom();
const MFR_ADDR = mfrWallet.address;
const CONTRACT_ADDR = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";

async function createSignedIssuePayload(
  unitId: number | string,
  wallet: any,
  overrides: Record<string, any> = {}
) {
  const chainId = overrides.chainId ?? 11155111;
  const contractAddress = (overrides.contractAddress ?? CONTRACT_ADDR).toLowerCase();
  const serialHash = overrides.serialHash ?? TEST_SERIAL_HASH;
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

// Mock contract for posVerify tests
vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: (target: string, runner?: any) => {
      return {
        target,
        runner,
        unitCounter: () => Promise.resolve(BigInt(200)),
        recalledRoots: () => Promise.resolve(false),
        unitBySerialHash: () => Promise.resolve(BigInt(0)),
        getUnitDetails: (unitId: number | string) => Promise.resolve({
          parentId: BigInt(0),
          rootId: BigInt(unitId),
          level: BigInt(4),
          quantity: BigInt(1),
          manufacturer: MFR_ADDR,
          currentOwner: "0xe88a5608b536bcc9d557823234baca9a00f2540b",
          pendingReceiver: ethers.ZeroAddress,
          metadata: "Amoxicillin 500mg - Minted Unit",
          status: 0,
          serialHash: TEST_SERIAL_HASH,
          expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
        }),
      } as unknown as ethers.Contract;
    },
  };
});

describe("Step 1.13: Server-Side Seal Issuance Pipeline & Verification", () => {
  const originalEnv = { ...process.env };
  const TEST_TENANT_KEY = "pt_live_test_manufacturer_key_999";

  let inMemoryDb: Record<string, any> = {};
  const inMemoryUsedNonces: Set<string> = new Set();

  const mockDbPool: any = {
    query: vi.fn(async (sql: string, params: any[]) => {
      const cleanSql = sql.replace(/\s+/g, " ").trim();

      // Handle used nonces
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

      // Handle SELECT 1 FROM seal_secrets (health check ping)
      if (cleanSql.includes("SELECT 1 FROM seal_secrets")) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }

      // Handle scans table
      if (cleanSql.includes("INSERT INTO scans")) {
        return {
          rows: [{
            scan_count: 1,
            first_scan: Math.floor(Date.now() / 1000),
            last_scan: Math.floor(Date.now() / 1000),
          }],
          rowCount: 1,
        };
      }

      // Handle scan_logs table
      if (cleanSql.includes("INSERT INTO scan_logs")) {
        return { rows: [{ scan_date: new Date().toISOString() }], rowCount: 1 };
      }

      // Handle SELECT for getSealRecord
      if (cleanSql.includes("SELECT unit_id, verifier, scheme, state")) {
        const unitId = String(params[0]);
        const record = inMemoryDb[unitId];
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

      // Handle INSERT INTO seal_secrets ON CONFLICT DO UPDATE WHERE seal_secrets.state <> 'active' OR EXCLUDED.state = 'VERIFIED'
      if (cleanSql.includes("INSERT INTO seal_secrets")) {
        const unitId = String(params[0]);
        const existing = inMemoryDb[unitId];
        const newState = params[6];
        if (existing && existing.state === "active" && newState === "active") {
          // Idempotency: WHERE seal_secrets.state <> 'active' prevents overwrite!
          return { rows: [], rowCount: 0 };
        }
        inMemoryDb[unitId] = {
          unitId: String(params[0]),
          chainId: params[1],
          contractAddress: params[2],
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

      return { rows: [], rowCount: 0 };
    }),
  };

  beforeEach(() => {
    inMemoryDb = {};
    inMemoryUsedNonces.clear();
    resetRateLimitStore();
    resetTenantQuotaMemory();
    setMockNeonPool(mockDbPool);

    process.env.NEXT_PUBLIC_CHAIN_ID = "11155111";
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
    process.env.SEAL_PEPPER = "test-seal-pepper-for-issuance-suite";

    registerTenantInMemory({
      id: "tenant-manufacturer",
      name: "Authorized Manufacturer",
      apiKeyHash: hashApiKey(TEST_TENANT_KEY),
      tier: "enterprise",
      dailyQuota: 5000,
      allowedVendors: ["*"],
      status: "active",
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    setMockNeonPool(null);
    resetRateLimitStore();
    resetTenantQuotaMemory();
    vi.restoreAllMocks();
  });

  it("1. should return 201 with a valid 12-character Crockford secret for a newly minted unit", async () => {
    const signedPayload = await createSignedIssuePayload(101, mfrWallet);
    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.10",
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify(signedPayload),
    });

    const res = await issueSealPost(req);
    expect(res.status).toBe(201);
    const data = await res.json();

    expect(data.success).toBe(true);
    expect(String(data.unitId)).toBe("101");
    expect(data.secret).toBeDefined();
    expect(data.secret).toHaveLength(12);

    // Validate Crockford Base32 charset
    for (const char of data.secret) {
      expect(CROCKFORD_ALPHABET.includes(char)).toBe(true);
    }
    expect(data.secret).not.toMatch(/[ILOUilou]/);

    // Validate durable row inserted into database
    const saved = inMemoryDb["101"];
    expect(saved).toBeDefined();
    expect(saved.state).toBe("active");
    expect(saved.verifier).toMatch(/^v2:[0-9a-fA-F]{64}$/);

    // Validate verifier matches HMAC of the issued secret
    const expectedVerifier = computeSealVerifier(
      "101",
      data.secret,
      "v2",
      {
        chainId: 11155111,
        contractAddress: "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc",
        serialHash: TEST_SERIAL_HASH,
      }
    );
    expect(saved.verifier).toBe(expectedVerifier);
  });

  it("2. should return 409 Conflict when called a second time for the same unit (idempotency)", async () => {
    // Seed unit #101 as already active in DB
    inMemoryDb["101"] = {
      unitId: "101",
      verifier: "v2:existing_secret_hash_value_1234567890abcdef",
      scheme: 2,
      state: "active",
      failedAttempts: 0,
      chainId: 11155111,
      contractAddress: "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc",
      serialHash: TEST_SERIAL_HASH,
    };

    const signedPayload = await createSignedIssuePayload(101, mfrWallet);
    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.11",
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify(signedPayload),
    });

    const res = await issueSealPost(req);
    expect(res.status).toBe(409);
    const data = await res.json();

    expect(data.success).toBe(false);
    expect(data.error).toBe("ALREADY_ISSUED");
    // Crucial security invariant: the secret must NEVER be returned again on 409
    expect(data.secret).toBeUndefined();

    // Verify existing record was untouched
    expect(inMemoryDb["101"].verifier).toBe("v2:existing_secret_hash_value_1234567890abcdef");
  });

  it("3. should return 405 Method Not Allowed on HTTP GET", async () => {
    const res = await issueSealGet();
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("POST");
    const data = await res.json();
    expect(data.error).toBe("METHOD_NOT_ALLOWED");
  });

  it("4. should return 401 Unauthorized when unauthenticated and demo fallback disabled", async () => {
    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.12",
        // No x-tenant-key
      },
      body: JSON.stringify({ unitId: 102, serialHash: TEST_SERIAL_HASH }),
    });

    (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";
    const res = await issueSealPost(req);
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.success).toBe(false);
    expect(data.error).toBe("MISSING_TENANT_KEY");
  });

  it("5. should return 429 when rate limit of 10 req/min per IP is exceeded", async () => {
    const spamIp = "198.51.100.99";

    for (let i = 1; i <= 10; i++) {
      const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": spamIp,
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({ unitId: 200 + i, serialHash: TEST_SERIAL_HASH }),
      });
      const res = await issueSealPost(req);
      expect(res.status).not.toBe(429);
    }

    // 11th request must receive HTTP 429
    const reqBlocked = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": spamIp,
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({ unitId: 211, serialHash: TEST_SERIAL_HASH }),
    });
    const resBlocked = await issueSealPost(reqBlocked);
    expect(resBlocked.status).toBe(429);
    expect(resBlocked.headers.get("Retry-After")).toBeDefined();
  });

  it("6. should return HTTP 200 on /api/pos/verify for minted unit with durable row in production (proves no 503)", async () => {
    // 1. Issue seal for unit #105
    const signedPayload = await createSignedIssuePayload(105, mfrWallet);
    const issueReq = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.20",
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify(signedPayload),
    });
    const issueRes = await issueSealPost(issueReq);
    expect(issueRes.status).toBe(201);
    const { secret } = await issueRes.json();

    // 2. Set strict production mode
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";
    process.env.DEMO_SANDBOX_ENABLED = "false";

    // 3. Verify unit #105 at /api/pos/verify
    const verifyReq = new NextRequest("http://localhost:3000/api/pos/verify", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.30",
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: 105,
        serial: TEST_SERIAL,
        scratchSecret: secret,
      }),
    });

    const verifyRes = await posVerifyPost(verifyReq);
    // MUST NOT return 503 STORE_UNAVAILABLE
    expect(verifyRes.status).toBe(200);
    const verifyData = await verifyRes.json();
    expect(verifyData.authentic).toBe(true);
    expect(verifyData.tiers.tier5_tamperValid).toBe(true);
    expect(verifyData.tamperSealStatus).toBe("consumed");
  });

  it("7. should throw an explicit Error in generateClientSerial if crypto.getRandomValues is absent (no Math.random fallback)", () => {
    const origGetRandomValues = globalThis.crypto?.getRandomValues;

    try {
      // Stub crypto.getRandomValues as undefined
      Object.defineProperty(globalThis.crypto, "getRandomValues", {
        value: undefined,
        configurable: true,
      });

      expect(() => generateClientSerial(20)).toThrow(/CSPRNG unavailable|crypto\.getRandomValues/i);
    } finally {
      if (origGetRandomValues) {
        Object.defineProperty(globalThis.crypto, "getRandomValues", {
          value: origGetRandomValues,
          configurable: true,
        });
      }
    }
  });

  it("8. should store and retrieve client-side serial in clientUnits.ts as cache fallback", () => {
    // Mock window / localStorage
    const storage: Record<string, string> = {};
    const mockLocalStorage = {
      getItem: (k: string) => storage[k] || null,
      setItem: (k: string, v: string) => { storage[k] = v; },
      removeItem: (k: string) => { delete storage[k]; },
      clear: () => { Object.keys(storage).forEach((k) => delete storage[k]); },
    };

    const origWindow = globalThis.window;
    (globalThis as any).window = { localStorage: mockLocalStorage };
    (globalThis as any).localStorage = mockLocalStorage;

    try {
      saveKnownSerial(101, "CD360DWJZHAXPCNRDVF7", "Paracetamol", TEST_SERIAL_HASH);

      const retrieved = getKnownSerial(101);
      expect(retrieved).toBe("CD360DWJZHAXPCNRDVF7");

      const all = getAllKnownSerials();
      expect(all["101"]).toBeDefined();
      expect(all["101"].serial).toBe("CD360DWJZHAXPCNRDVF7");

      expect(getKnownSerial(999)).toBeNull();
    } finally {
      (globalThis as any).window = origWindow;
    }
  });

  it("9. should verify seal_secrets ping and latency measurement in /api/health", async () => {
    const res = await healthGet();
    const data = await res.json();
    expect(data.sealStore).toBeDefined();
    expect(data.sealStore.status).toBe("reachable");
    expect(typeof data.sealStore.latencyMs).toBe("number");
  });

  it("10. should reject seal issuance when requested serialHash does not match on-chain serialHash", async () => {
    const mismatchedHash = ethers.keccak256(ethers.toUtf8Bytes("DIFFERENT_SERIAL"));
    const signedPayload = await createSignedIssuePayload(102, mfrWallet, { serialHash: mismatchedHash });
    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify(signedPayload),
    });

    const res = await issueSealPost(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("SERIAL_HASH_MISMATCH");
  });

  it("11. should reject seal issuance when caller is not authorized for the unit manufacturer", async () => {
    registerTenantInMemory({
      id: "tenant-restricted",
      name: "Restricted Pharmacy",
      apiKeyHash: hashApiKey("pt_restricted_key"),
      tier: "standard",
      dailyQuota: 50,
      allowedVendors: ["0x1111111111111111111111111111111111111111"],
      status: "active",
    });

    const signedPayload = await createSignedIssuePayload(103, mfrWallet);
    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-key": "pt_restricted_key",
      },
      body: JSON.stringify(signedPayload),
    });

    const res = await issueSealPost(req);
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toBe("FORBIDDEN");
  });

  it("12. should reject seal issuance on invalid or non-numeric unitId", async () => {
    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: "not-a-number",
        serialHash: TEST_SERIAL_HASH,
      }),
    });

    const res = await issueSealPost(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("INVALID_UNIT_ID");
  });
});
