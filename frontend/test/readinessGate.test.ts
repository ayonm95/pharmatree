import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

// Mock RPC provider
const mockProvider = {
  getNetwork: vi.fn(),
  getCode: vi.fn(),
  getBalance: vi.fn(),
};

vi.mock("@/lib/rpc", () => ({
  getReadonlyProvider: () => mockProvider,
}));

let mockUnitCounterValue = BigInt(14);
let mockDefaultAdminValue = "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811";
let mockBatchCounterValue = BigInt(2);
let mockHasRoleFn: (role: string, account: string) => Promise<boolean> = async () => true;

// Mock ethers
vi.mock("ethers", async (importOriginal) => {
  const actual: any = await importOriginal();

  function MockContract() {
    return {
      unitCounter: vi.fn().mockImplementation(() => Promise.resolve(mockUnitCounterValue)),
      defaultAdmin: vi.fn().mockImplementation(() => Promise.resolve(mockDefaultAdminValue)),
      batchCounter: vi.fn().mockImplementation(() => Promise.resolve(mockBatchCounterValue)),
      hasRole: vi.fn().mockImplementation((role: string, account: string) => mockHasRoleFn(role, account)),
    };
  }

  function MockWallet() {
    return {
      address: "0x335684Cfb813f673fed3f2bb87BF2778D4E96A72",
    };
  }

  return {
    ...actual,
    ethers: {
      ...actual.ethers,
      Contract: MockContract,
      Wallet: MockWallet,
    },
  };
});

// Mock database
const mockQuery = vi.fn();
const mockInitDbSchema = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/db", () => ({
  neonPool: {
    query: (...args: any[]) => mockQuery(...args),
  },
  initDbSchema: () => mockInitDbSchema(),
}));

// Mock rateLimit / Upstash
const mockPing = vi.fn().mockResolvedValue("PONG");

vi.mock("@/lib/rateLimit", () => ({
  isUpstashConfigured: () => true,
}));

vi.mock("@upstash/redis", () => ({
  Redis: {
    fromEnv: () => ({
      ping: () => mockPing(),
    }),
  },
}));

describe("Step 1.16: Automated Deployment Readiness Gate (/api/ready)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.READY_TOKEN = "test-secret-token-12345";
    process.env.SEPOLIA_CHAIN_ID = "11155111";
    process.env.RELAYER_PRIVATE_KEY = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.APP_ENV = "test";

    mockProvider.getNetwork.mockResolvedValue({ chainId: BigInt(11155111) });
    mockProvider.getCode.mockResolvedValue("0x608060405234801561001057600080fd5b50"); // valid bytecode
    mockProvider.getBalance.mockResolvedValue(BigInt("100000000000000000")); // 0.1 ETH
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("schema_migrations")) {
        return {
          rows: [
            { name: "001_initial_schema.sql" },
            { name: "002_composite_key_seal_secrets.sql" },
            { name: "003_drop_serial_column_safe.sql" },
          ],
          rowCount: 3,
        };
      }
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    });
  });

  it("1. Public Access: returns 200 and clean booleans without leaking relayer balance or addresses", async () => {
    // Clear cache by importing fresh module or advancing time
    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready");
    const res = await GET(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ready).toBe(true);
    expect(json.status).toBe("ready");
    expect(json.commitSha).toBeDefined();
    expect(typeof json.commitSha).toBe("string");
    expect(res.headers.get("x-deployment-sha")).toBe(json.commitSha);

    // Verify ZERO public leakage: checks, pendingMigrations, missingEnv, placeholderEnv, details are omitted
    expect(json.checks).toBeUndefined();
    expect(json.pendingMigrations).toBeUndefined();
    expect(json.details).toBeUndefined();
    expect(json.missingEnv).toBeUndefined();
    expect(json.placeholderEnv).toBeUndefined();
    expect(json.relayerAddress).toBeUndefined();
    expect(json.balanceEth).toBeUndefined();
  });

  it("2. Gated Telemetry: discloses full diagnostics when valid x-ready-token is supplied", async () => {
    // Advance time past 10s cache TTL to trigger fresh probe
    vi.setSystemTime(Date.now() + 15_000);

    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.ready).toBe(true);
    expect(json.checks).toEqual({
      rpc: "ok",
      database: "ok",
      redis: "ok",
      relayer: "ok",
      env: "ok",
    });
    expect(json.pendingMigrations).toEqual([]);
    expect(Array.isArray(json.missingEnv)).toBe(true);
    expect(Array.isArray(json.placeholderEnv)).toBe(true);
    expect(json.details).toBeDefined();
    expect(json.details.relayer.address).toBe("0x335684Cfb813f673fed3f2bb87BF2778D4E96A72");
    expect(json.details.relayer.balanceEth).toBe("0.1000");
    expect(json.details.rpc.chainId).toBe(11155111);
    expect(json.details.rpc.totalUnits).toBe(14);
    expect(json.details.database.connected).toBe(true);
  });

  it("3. In-Memory Caching: serves cached result within 10s to prevent database pool exhaustion", async () => {
    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready");

    const res1 = await GET(req);
    expect(res1.status).toBe(200);

    // Call again immediately within TTL
    const res2 = await GET(req);
    const json2 = await res2.json();
    expect(json2.cached).toBe(true);
    expect(json2.commitSha).toBeDefined();
    expect(res2.headers.get("x-deployment-sha")).toBe(json2.commitSha);
  });

  it("4. RPC Failure Mode: returns 503 when contract bytecode is missing on chain", async () => {
    vi.setSystemTime(Date.now() + 20_000);
    mockProvider.getCode.mockResolvedValue("0x"); // Empty code

    const { GET } = await import("@/app/api/ready/route");
    // Public unauthenticated caller: receives 503 with clean boolean and no checks leak
    const publicReq = new NextRequest("http://localhost:3000/api/ready");
    const publicRes = await GET(publicReq);
    expect(publicRes.status).toBe(503);
    const publicJson = await publicRes.json();
    expect(publicJson.ready).toBe(false);
    expect(publicJson.status).toBe("not_ready");
    expect(publicJson.checks).toBeUndefined();

    // Authenticated caller: receives 503 with specific subsystem failure
    const authReq = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const authRes = await GET(authReq);
    expect(authRes.status).toBe(503);
    const authJson = await authRes.json();
    expect(authJson.ready).toBe(false);
    expect(authJson.status).toBe("not_ready");
    expect(authJson.checks.rpc).toBe("fail");
  });

  it("5. Database Failure Mode: returns 503 when Neon seal_secrets query fails", async () => {
    vi.setSystemTime(Date.now() + 35_000);
    mockProvider.getCode.mockResolvedValue("0x608060405234801561001057600080fd5b50");
    mockQuery.mockRejectedValue(new Error("Connection terminated unexpectedly"));

    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(503);

    const json = await res.json();
    expect(json.ready).toBe(false);
    expect(json.status).toBe("not_ready");
    expect(json.checks.database).toBe("fail");
  });

  it("6. Relayer Solvency Gate: returns 503 when relayer balance is below 0.01 ETH", async () => {
    vi.setSystemTime(Date.now() + 50_000);
    mockQuery.mockResolvedValue({ rows: [{ "?column?": 1 }], rowCount: 1 });
    mockProvider.getBalance.mockResolvedValue(BigInt("5000000000000000")); // 0.005 ETH (< 0.01 threshold)

    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(503);

    const json = await res.json();
    expect(json.ready).toBe(false);
    expect(json.status).toBe("not_ready");
    expect(json.checks.relayer).toBe("fail");
  });

  it("7. Cutoff Verification Gate: returns 503 when on-chain unitCounter is below legacy cutoff", async () => {
    vi.setSystemTime(Date.now() + 65_000);
    mockProvider.getCode.mockResolvedValue("0x608060405234801561001057600080fd5b50");
    mockProvider.getBalance.mockResolvedValue(BigInt("100000000000000000")); // 0.1 ETH
    mockUnitCounterValue = BigInt(10); // Below 14

    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(503);

    const json = await res.json();
    expect(json.ready).toBe(false);
    expect(json.status).toBe("not_ready");
    expect(json.checks.rpc).toBe("fail");
  });

  it("8. Commit SHA Exposure: exposes VERCEL_GIT_COMMIT_SHA in body and X-Deployment-Sha header", async () => {
    vi.setSystemTime(Date.now() + 85_000);
    const originalSha = process.env.VERCEL_GIT_COMMIT_SHA;
    process.env.VERCEL_GIT_COMMIT_SHA = "7cb67c2e9d2468135790abcdef1234567890dead";
    try {
      mockProvider.getCode.mockResolvedValue("0x608060405234801561001057600080fd5b50");
      mockProvider.getBalance.mockResolvedValue(BigInt("100000000000000000"));
      mockUnitCounterValue = BigInt(14);
      mockQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("schema_migrations")) {
          return {
            rows: [
              { name: "001_initial_schema.sql" },
              { name: "002_composite_key_seal_secrets.sql" },
            ],
            rowCount: 2,
          };
        }
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      });

      const { GET } = await import("@/app/api/ready/route");
      const req = new NextRequest("http://localhost:3000/api/ready");
      const res = await GET(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.commitSha).toBe("7cb67c2e9d2468135790abcdef1234567890dead");
      expect(res.headers.get("x-deployment-sha")).toBe("7cb67c2e9d2468135790abcdef1234567890dead");
    } finally {
      if (originalSha !== undefined) {
        process.env.VERCEL_GIT_COMMIT_SHA = originalSha;
      } else {
        delete process.env.VERCEL_GIT_COMMIT_SHA;
      }
    }
  });

  it("9. Migration Decoupling: DB at 002 returns HTTP 200 ready: true with pendingMigrations: ['003_drop_serial_column_safe.sql']", async () => {
    vi.setSystemTime(Date.now() + 105_000);
    mockProvider.getCode.mockResolvedValue("0x608060405234801561001057600080fd5b50");
    mockProvider.getBalance.mockResolvedValue(BigInt("100000000000000000"));
    mockUnitCounterValue = BigInt(14);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("schema_migrations")) {
        return {
          rows: [
            { name: "001_initial_schema.sql" },
            { name: "002_composite_key_seal_secrets.sql" },
          ],
          rowCount: 2,
        };
      }
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    });

    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.ready).toBe(true);
    expect(json.status).toBe("ready");
    expect(json.checks.database).toBe("ok");
    expect(json.pendingMigrations).toEqual(["003_drop_serial_column_safe.sql"]);
  });

  it("10. Migration Decoupling: DB at 003 returns HTTP 200 ready: true with pendingMigrations: []", async () => {
    vi.setSystemTime(Date.now() + 125_000);
    mockProvider.getCode.mockResolvedValue("0x608060405234801561001057600080fd5b50");
    mockProvider.getBalance.mockResolvedValue(BigInt("100000000000000000"));
    mockUnitCounterValue = BigInt(14);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("schema_migrations")) {
        return {
          rows: [
            { name: "001_initial_schema.sql" },
            { name: "002_composite_key_seal_secrets.sql" },
            { name: "003_drop_serial_column_safe.sql" },
          ],
          rowCount: 3,
        };
      }
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    });

    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.ready).toBe(true);
    expect(json.status).toBe("ready");
    expect(json.checks.database).toBe("ok");
    expect(json.pendingMigrations).toEqual([]);
  });

  it("11. Migration Decoupling: DB at 001 (missing 002) returns HTTP 503 ready: false", async () => {
    vi.setSystemTime(Date.now() + 145_000);
    mockProvider.getCode.mockResolvedValue("0x608060405234801561001057600080fd5b50");
    mockProvider.getBalance.mockResolvedValue(BigInt("100000000000000000"));
    mockUnitCounterValue = BigInt(14);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("schema_migrations")) {
        return {
          rows: [{ name: "001_initial_schema.sql" }],
          rowCount: 1,
        };
      }
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    });

    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(503);

    const json = await res.json();
    expect(json.ready).toBe(false);
    expect(json.status).toBe("not_ready");
    expect(json.checks.database).toBe("fail");
    expect(json.details.database.error).toContain("Schema migration behind");
    expect(json.details.database.error).toContain("002_composite_key_seal_secrets.sql");
  });

  it("12. Migration Decoupling: DB down / schema_migrations query throws returns HTTP 503 ready: false", async () => {
    vi.setSystemTime(Date.now() + 165_000);
    mockProvider.getCode.mockResolvedValue("0x608060405234801561001057600080fd5b50");
    mockProvider.getBalance.mockResolvedValue(BigInt("100000000000000000"));
    mockUnitCounterValue = BigInt(14);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("schema_migrations")) {
        throw new Error('relation "schema_migrations" does not exist');
      }
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    });

    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(503);

    const json = await res.json();
    expect(json.ready).toBe(false);
    expect(json.status).toBe("not_ready");
    expect(json.checks.database).toBe("fail");
    expect(json.details.database.error).toContain('relation "schema_migrations" does not exist');
  });

  it("13. Environment Gating: Without token, response body has no missingEnv or placeholderEnv keys", async () => {
    vi.setSystemTime(Date.now() + 185_000);
    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready");
    const res = await GET(req);
    const json = await res.json();

    expect(json).not.toHaveProperty("missingEnv");
    expect(json).not.toHaveProperty("placeholderEnv");
    expect(json).not.toHaveProperty("details");
    expect(json).not.toHaveProperty("checks");
    expect(json).not.toHaveProperty("pendingMigrations");
  });

  it("14. Environment Gating: With token, lists missingEnv and placeholderEnv names only", async () => {
    vi.setSystemTime(Date.now() + 205_000);
    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { "x-ready-token": "test-secret-token-12345" },
    });
    const res = await GET(req);
    const json = await res.json();

    expect(json).toHaveProperty("missingEnv");
    expect(json).toHaveProperty("placeholderEnv");
    expect(Array.isArray(json.missingEnv)).toBe(true);
    expect(Array.isArray(json.placeholderEnv)).toBe(true);
    // Never leaks secrets or values
    const out = JSON.stringify(json);
    expect(out).not.toContain("0x4444");
    expect(out).not.toContain("testpassword");
  });

  it("15. Environment Gating: Unset Upstash/KV in production fails ready with 503 and checks.env fail", async () => {
    vi.setSystemTime(Date.now() + 225_000);
    const origAppEnv = process.env.APP_ENV;
    const origUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
    const origUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    const origKvUrl = process.env.KV_REST_API_URL;
    const origKvToken = process.env.KV_REST_API_TOKEN;

    try {
      process.env.APP_ENV = "production";
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;
      delete process.env.KV_REST_API_URL;
      delete process.env.KV_REST_API_TOKEN;

      const { GET } = await import("@/app/api/ready/route");
      const req = new NextRequest("http://localhost:3000/api/ready", {
        headers: { "x-ready-token": "test-secret-token-12345" },
      });
      const res = await GET(req);
      expect(res.status).toBe(503);

      const json = await res.json();
      expect(json.ready).toBe(false);
      expect(json.checks.env).toBe("fail");
      expect(json.missingEnv).toContain("UPSTASH_REDIS_REST_URL|KV_REST_API_URL");
      expect(json.missingEnv).toContain("UPSTASH_REDIS_REST_TOKEN|KV_REST_API_TOKEN");
    } finally {
      process.env.APP_ENV = origAppEnv;
      if (origUpstashUrl) process.env.UPSTASH_REDIS_REST_URL = origUpstashUrl;
      if (origUpstashToken) process.env.UPSTASH_REDIS_REST_TOKEN = origUpstashToken;
      if (origKvUrl) process.env.KV_REST_API_URL = origKvUrl;
      if (origKvToken) process.env.KV_REST_API_TOKEN = origKvToken;
    }
  });

  it("16. Bearer Token Auth: discloses diagnostics when Authorization: Bearer <READY_TOKEN> is provided", async () => {
    vi.setSystemTime(Date.now() + 245_000);
    const { GET } = await import("@/app/api/ready/route");
    const req = new NextRequest("http://localhost:3000/api/ready", {
      headers: { authorization: "Bearer test-secret-token-12345" },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ready).toBe(true);
    expect(json.checks).toBeDefined();
    expect(json.checks.rpc).toBe("ok");
    expect(json.pendingMigrations).toBeDefined();
    expect(json.details).toBeDefined();
  });

  it("17. Cold-Start Tolerance: survives 3,000 ms Neon cold-start delay without 503 and never invokes initDbSchema()", async () => {
    const t17 = Date.now() + 20_000;
    vi.useFakeTimers();
    vi.setSystemTime(t17);

    try {
      mockQuery.mockImplementation((sql: string) => {
        return new Promise((resolve) => {
          setTimeout(() => {
            if (sql.includes("schema_migrations")) {
              resolve({
                rows: [
                  { name: "001_initial_schema.sql" },
                  { name: "002_composite_key_seal_secrets.sql" },
                  { name: "003_drop_serial_column_safe.sql" },
                ],
                rowCount: 3,
              });
            } else {
              resolve({ rows: [{ "?column?": 1 }], rowCount: 1 });
            }
          }, 1_100);
        });
      });

      const { GET } = await import("@/app/api/ready/route");
      const req = new NextRequest("http://localhost:3000/api/ready", {
        headers: { "x-ready-token": "test-secret-token-12345" },
      });
      const pendingRes = GET(req);
      await vi.advanceTimersByTimeAsync(3_500);

      const res = await pendingRes;
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.ready).toBe(true);
      expect(json.checks.database).toBe("ok");
      expect(mockInitDbSchema).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.setSystemTime(t17 + 20_000);
    }
  });

  it("18. Lightweight Hot Path & Uncached 503: runs SELECT 1 + schema_migrations + seal_secrets without DDL and never caches 503", async () => {
    vi.setSystemTime(Date.now() + 20_000);
    const { GET } = await import("@/app/api/ready/route");

    // 1. Verify lightweight read-only probe queries (zero DDL)
    const okRes = await GET(
      new NextRequest("http://localhost:3000/api/ready", {
        headers: { "x-ready-token": "test-secret-token-12345" },
      })
    );
    expect(okRes.status).toBe(200);
    expect(mockInitDbSchema).not.toHaveBeenCalled();

    const executedSql = mockQuery.mock.calls.map((c) => String(c[0]));
    expect(executedSql).toContain("SELECT 1;");
    expect(executedSql).toContain("SELECT name FROM schema_migrations;");
    expect(executedSql).toContain("SELECT 1 FROM seal_secrets LIMIT 1;");
    for (const sql of executedSql) {
      expect(sql).not.toMatch(/CREATE\s+TABLE|ALTER\s+TABLE/i);
    }

    // 2. Verify 503 is uncached (Cache-Control: no-store) and next probe recovers immediately
    vi.setSystemTime(Date.now() + 20_000);
    mockQuery.mockRejectedValueOnce(new Error("Neon compute waking up"));
    const failRes = await GET(new NextRequest("http://localhost:3000/api/ready"));
    expect(failRes.status).toBe(503);
    expect(failRes.headers.get("cache-control")).toBe("no-store");

    const recoverRes = await GET(new NextRequest("http://localhost:3000/api/ready"));
    expect(recoverRes.status).toBe(200);
    const recoverJson = await recoverRes.json();
    expect(recoverJson.ready).toBe(true);
    expect(recoverJson.cached).toBe(false);
  });

  describe("PharmaTree v3 Readiness Gate (CONTRACT_VERSION=v3)", () => {
    const origVersion = process.env.CONTRACT_VERSION;
    const origV3Contract = process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT;
    const origSafeAdmin = process.env.SAFE_ADMIN_ADDRESS;
    const origSignerEnc = process.env.SIGNER_ENCRYPTION_KEY;
    const origAppEnv = process.env.APP_ENV;

    beforeEach(() => {
      process.env.CONTRACT_VERSION = "v3";
      process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT = "0x1111111111111111111111111111111111111111";
      process.env.SAFE_ADMIN_ADDRESS = "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811";
      process.env.SIGNER_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
      process.env.APP_ENV = "test";
      mockDefaultAdminValue = "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811";
      mockBatchCounterValue = BigInt(2);
      mockHasRoleFn = async () => true;
      mockQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("schema_migrations")) {
          return {
            rows: [
              { name: "001_initial_schema.sql" },
              { name: "002_composite_key_seal_secrets.sql" },
              { name: "003_drop_serial_column_safe.sql" },
              { name: "004_pharmatree_v3_schema.sql" },
            ],
            rowCount: 4,
          };
        }
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      });
    });

    afterEach(() => {
      if (origVersion !== undefined) process.env.CONTRACT_VERSION = origVersion;
      else delete process.env.CONTRACT_VERSION;
      if (origV3Contract !== undefined) process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT = origV3Contract;
      else delete process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT;
      if (origSafeAdmin !== undefined) process.env.SAFE_ADMIN_ADDRESS = origSafeAdmin;
      else delete process.env.SAFE_ADMIN_ADDRESS;
      if (origSignerEnc !== undefined) process.env.SIGNER_ENCRYPTION_KEY = origSignerEnc;
      else delete process.env.SIGNER_ENCRYPTION_KEY;
      if (origAppEnv !== undefined) process.env.APP_ENV = origAppEnv;
      else delete process.env.APP_ENV;
    });

    it("19. returns 200 ready when PharmaTreeV3 bytecode, Safe defaultAdmin, role grants, and migration 004 are present", async () => {
      vi.setSystemTime(Date.now() + 20_000);
      const { GET } = await import("@/app/api/ready/route");
      const res = await GET(
        new NextRequest("http://localhost:3000/api/ready", {
          headers: { "x-ready-token": "test-secret-token-12345" },
        })
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.ready).toBe(true);
      expect(json.checks).toEqual({
        rpc: "ok",
        database: "ok",
        redis: "ok",
        relayer: "ok",
        env: "ok",
      });
      expect(json.details.contractVersion).toBe("v3");
      expect(json.details.rpc.defaultAdmin).toBe("0x0804201DF0d4Be73C24bf2dc1BADed2E14973811");
      expect(json.details.rpc.rolesVerified).toContain("MANUFACTURER_ROLE");
      expect(json.details.rpc.rolesVerified).toContain("HANDLER_ROLE");
      expect(json.details.rpc.rolesVerified).toContain("DISPENSER_ROLE");
      expect(json.details.rpc.rolesVerified).toContain("QA_ROLE");
    });

    it("20. fails 503 when PharmaTreeV3 bytecode is missing (0x)", async () => {
      vi.setSystemTime(Date.now() + 20_000);
      mockProvider.getCode.mockResolvedValue("0x");
      const { GET } = await import("@/app/api/ready/route");
      const res = await GET(
        new NextRequest("http://localhost:3000/api/ready", {
          headers: { "x-ready-token": "test-secret-token-12345" },
        })
      );
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.ready).toBe(false);
      expect(json.checks.rpc).toBe("fail");
    });

    it("21. fails 503 when defaultAdmin() mismatches Safe address or is zero", async () => {
      vi.setSystemTime(Date.now() + 20_000);
      mockDefaultAdminValue = "0x000000000000000000000000000000000000dEaD";
      const { GET } = await import("@/app/api/ready/route");
      const res = await GET(
        new NextRequest("http://localhost:3000/api/ready", {
          headers: { "x-ready-token": "test-secret-token-12345" },
        })
      );
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.ready).toBe(false);
      expect(json.checks.rpc).toBe("fail");
      expect(json.details.rpc.error).toContain("does not match configured Safe admin");
    });

    it("22. fails 503 when a required v3 role grant is missing", async () => {
      vi.setSystemTime(Date.now() + 20_000);
      const { QA_ROLE } = await import("@/lib/v3/pharmaTreeV3");
      mockHasRoleFn = async (role: string) => role !== QA_ROLE;
      const { GET } = await import("@/app/api/ready/route");
      const res = await GET(
        new NextRequest("http://localhost:3000/api/ready", {
          headers: { "x-ready-token": "test-secret-token-12345" },
        })
      );
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.ready).toBe(false);
      expect(json.checks.rpc).toBe("fail");
      expect(json.details.rpc.error).toContain("QA_ROLE");
    });

    it("23. fails 503 when 004_pharmatree_v3_schema.sql is missing from schema_migrations", async () => {
      vi.setSystemTime(Date.now() + 20_000);
      mockQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("schema_migrations")) {
          return {
            rows: [
              { name: "001_initial_schema.sql" },
              { name: "002_composite_key_seal_secrets.sql" },
              { name: "003_drop_serial_column_safe.sql" },
            ],
            rowCount: 3,
          };
        }
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      });
      const { GET } = await import("@/app/api/ready/route");
      const res = await GET(
        new NextRequest("http://localhost:3000/api/ready", {
          headers: { "x-ready-token": "test-secret-token-12345" },
        })
      );
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.ready).toBe(false);
      expect(json.checks.database).toBe("fail");
      expect(json.details.database.error).toContain("004_pharmatree_v3_schema.sql");
    });
  });
});
