import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import {
  registerTenantInMemory,
  hashApiKey,
  resetTenantQuotaMemory,
} from "../src/lib/tenantAuth";
import {
  resetRateLimitStore,
  simulateRedisError,
} from "../src/lib/rateLimit";
import {
  DurableStoreUnavailable,
  resetInMemorySales,
} from "../src/lib/db";
import { POST as posSellPost } from "../src/app/api/pos/sell/route";

const TEST_TENANT_ID = "tenant-outcome-hint-test";
const TEST_API_KEY = "outcome-hint-test-key-2026";
const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const RELAYER_ADDR = new ethers.Wallet(RELAYER_PRIVATE_KEY).address;

let mockRelayerBalance = ethers.parseEther("1.0");
let mockMarkAsSoldError: Error | null = null;
let mockForwarderExecuteError: Error | null = null;
let mockReceiptResult: {
  status: number;
  blockNumber: number;
  logs: Array<{ topics: string[]; data: string }>;
} | null = null;
let mockReplayReceiptResult: {
  status: number;
  blockNumber: number;
  logs: Array<{ topics: string[]; data: string }>;
} | null = null;

type DbMockHooks = {
  reserveOutcome:
    | null
    | "THROW_STORE_UNAVAILABLE"
    | "CONFLICT_OTHER_KEY"
    | "CONFLICT_SAME_KEY"
    | "REPLAY_SUBMITTED";
  withRelayerLockMode: "PASS_THROUGH" | "THROW_PRE_CALLBACK" | "THROW_POST_CALLBACK";
  recordSaleSubmittedError: Error | null;
  recordSaleCompletedError: Error | null;
  recordSaleFailedError: Error | null;
};

const dbHooks: DbMockHooks = {
  reserveOutcome: null,
  withRelayerLockMode: "PASS_THROUGH",
  recordSaleSubmittedError: null,
  recordSaleCompletedError: null,
  recordSaleFailedError: null,
};

vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    PHARMA_TREE_FORWARDER_CONTRACT: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    getPharmaTreeContract: () => {
      const contract: Record<string, unknown> = {
        getUnitDetails: vi.fn().mockResolvedValue({
          manufacturer: RELAYER_ADDR,
          currentOwner: RELAYER_ADDR,
          pendingReceiver: ethers.ZeroAddress,
          quantity: BigInt(10),
          status: 0,
          serialHash: ethers.ZeroHash,
        }),
        markAsSold: Object.assign(
          vi.fn().mockImplementation(async () => {
            if (mockMarkAsSoldError) {
              throw mockMarkAsSoldError;
            }
            return {
              hash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              nonce: 1,
              wait: vi.fn().mockImplementation(async () => mockReceiptResult),
            };
          }),
          {
            staticCall: vi.fn().mockResolvedValue(undefined),
          }
        ),
        sellQuantityWithSerialHash: Object.assign(
          vi.fn().mockImplementation(async () => {
            if (mockMarkAsSoldError) {
              throw mockMarkAsSoldError;
            }
            return {
              hash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
              nonce: 2,
              wait: vi.fn().mockImplementation(async () => mockReceiptResult),
            };
          }),
          {
            staticCall: vi.fn().mockResolvedValue(undefined),
          }
        ),
      };
      return contract;
    },
    getPharmaTreeForwarderContract: () => ({
      verify: vi.fn().mockResolvedValue(true),
      execute: Object.assign(
        vi.fn().mockImplementation(async () => {
          if (mockForwarderExecuteError) {
            throw mockForwarderExecuteError;
          }
          return {
            hash: "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            nonce: 3,
            wait: vi.fn().mockImplementation(async () => mockReceiptResult),
          };
        }),
        {
          staticCall: vi.fn().mockResolvedValue(undefined),
        }
      ),
    }),
  };
});

vi.mock("@/lib/rpc", () => ({
  getReadonlyProvider: () => ({
    getBalance: vi.fn().mockImplementation(async () => mockRelayerBalance),
    getTransactionCount: vi.fn().mockResolvedValue(5),
    getTransactionReceipt: vi.fn().mockImplementation(async () => mockReplayReceiptResult),
  }),
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    reserveSaleConcurrencySafe: vi.fn().mockImplementation(async (opts) => {
      if (dbHooks.reserveOutcome === "THROW_STORE_UNAVAILABLE") {
        throw new actual.DurableStoreUnavailable(
          "Durable database unavailable for sales concurrency reservation in production."
        );
      }
      if (dbHooks.reserveOutcome === "CONFLICT_OTHER_KEY") {
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: "Unit sale already in progress by another terminal.",
          isSameKey: false,
        };
      }
      if (dbHooks.reserveOutcome === "CONFLICT_SAME_KEY") {
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: "A dispensing transaction with this Idempotency-Key is currently in progress.",
          isSameKey: true,
        };
      }
      if (dbHooks.reserveOutcome === "REPLAY_SUBMITTED") {
        return {
          outcome: "REPLAY",
          existingRecord: {
            idempotencyKey: opts.key,
            unitId: opts.unitId,
            quantity: opts.quantity,
            status: "SUBMITTED",
            txHash: "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            createdAt: Math.floor(Date.now() / 1000),
          },
        };
      }
      return actual.reserveSaleConcurrencySafe(opts);
    }),
    withRelayerLock: vi.fn().mockImplementation(async (action) => {
      if (dbHooks.withRelayerLockMode === "THROW_PRE_CALLBACK") {
        throw new actual.DurableStoreUnavailable(
          "Durable database required for relayer concurrency locks in production."
        );
      }
      if (dbHooks.withRelayerLockMode === "THROW_POST_CALLBACK") {
        try {
          return await action();
        } catch {
          throw new actual.DurableStoreUnavailable(
            "Durable database relayer concurrency lock unavailable in production."
          );
        }
      }
      return actual.withRelayerLock(action);
    }),
    recordSaleSubmitted: vi.fn().mockImplementation(async (...args: Parameters<typeof actual.recordSaleSubmitted>) => {
      if (dbHooks.recordSaleSubmittedError) {
        throw dbHooks.recordSaleSubmittedError;
      }
      return actual.recordSaleSubmitted(...args);
    }),
    recordSaleCompleted: vi.fn().mockImplementation(async (...args: Parameters<typeof actual.recordSaleCompleted>) => {
      if (dbHooks.recordSaleCompletedError) {
        throw dbHooks.recordSaleCompletedError;
      }
      return actual.recordSaleCompleted(...args);
    }),
    recordSaleFailed: vi.fn().mockImplementation(async (...args: Parameters<typeof actual.recordSaleFailed>) => {
      if (dbHooks.recordSaleFailedError) {
        throw dbHooks.recordSaleFailedError;
      }
      return actual.recordSaleFailed(...args);
    }),
  };
});

function buildSellRequest(opts: {
  ip?: string;
  tenantKey?: string | null;
  idempotencyKey?: string;
  body?: Record<string, unknown>;
}) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-vercel-forwarded-for": opts.ip ?? "198.51.100.42",
    "idempotency-key": opts.idempotencyKey ?? `hint-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
  if (opts.tenantKey !== null) {
    headers["X-Tenant-Key"] = opts.tenantKey ?? TEST_API_KEY;
  }
  return new NextRequest("http://localhost:3000/api/pos/sell", {
    method: "POST",
    headers,
    body: JSON.stringify(opts.body ?? { unitId: 1, quantity: 10 }),
  });
}

describe("POST /api/pos/sell outcome: 'not_executed' contract", () => {
  const origEnv = process.env.NODE_ENV;
  const origVercelEnv = process.env.VERCEL_ENV;
  const origRelayerKey = process.env.RELAYER_PRIVATE_KEY;
  const origUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const origUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    delete process.env.VERCEL_ENV;
    process.env.RELAYER_PRIVATE_KEY = RELAYER_PRIVATE_KEY;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    resetTenantQuotaMemory();
    resetRateLimitStore();
    resetInMemorySales();
    simulateRedisError(false);

    registerTenantInMemory({
      id: TEST_TENANT_ID,
      name: "Outcome Hint Pharmacy",
      apiKeyHash: hashApiKey(TEST_API_KEY),
      tier: "enterprise",
      dailyQuota: 100,
      allowedVendors: [RELAYER_ADDR.toLowerCase()],
      status: "active",
    });

    mockRelayerBalance = ethers.parseEther("1.0");
    mockMarkAsSoldError = null;
    mockForwarderExecuteError = null;
    const unitSoldTopic = ethers.id("UnitSold(uint256,address)");
    mockReceiptResult = {
      status: 1,
      blockNumber: 123456,
      logs: [
        {
          topics: [
            unitSoldTopic,
            ethers.zeroPadValue(ethers.toBeHex(1), 32),
            ethers.zeroPadValue(RELAYER_ADDR, 32),
          ],
          data: "0x",
        },
      ],
    };
    mockReplayReceiptResult = null;

    dbHooks.reserveOutcome = null;
    dbHooks.withRelayerLockMode = "PASS_THROUGH";
    dbHooks.recordSaleSubmittedError = null;
    dbHooks.recordSaleCompletedError = null;
    dbHooks.recordSaleFailedError = null;
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
    if (origVercelEnv !== undefined) process.env.VERCEL_ENV = origVercelEnv;
    else delete process.env.VERCEL_ENV;
    if (origRelayerKey !== undefined) process.env.RELAYER_PRIVATE_KEY = origRelayerKey;
    else delete process.env.RELAYER_PRIVATE_KEY;
    if (origUpstashUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = origUpstashUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (origUpstashToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = origUpstashToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
    simulateRedisError(false);
  });

  describe("1. Pre-broadcast failures emit outcome: 'not_executed'", () => {
    it("401 MISSING_TENANT_KEY emits outcome: 'not_executed'", async () => {
      const res = await posSellPost(buildSellRequest({ tenantKey: null }));
      const body = await res.json();
      expect(res.status).toBe(401);
      expect(body.error).toBe("MISSING_TENANT_KEY");
      expect(body.outcome).toBe("not_executed");
    });

    it("429 RATE_LIMITED emits outcome: 'not_executed'", async () => {
      const ip = "198.51.100.99";
      for (let i = 0; i < 30; i++) {
        await posSellPost(buildSellRequest({ ip, tenantKey: null }));
      }
      const res = await posSellPost(buildSellRequest({ ip, tenantKey: null }));
      const body = await res.json();
      expect(res.status).toBe(429);
      expect(body.error).toBe("RATE_LIMITED");
      expect(body.outcome).toBe("not_executed");
    });

    it("503 SPONSORED_SALES_DISABLED emits outcome: 'not_executed'", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("SPONSORED_SALES_DISABLED");
      expect(body.outcome).toBe("not_executed");
    });

    it("503 RATE_LIMIT_SERVICE_UNAVAILABLE emits outcome: 'not_executed'", async () => {
      simulateRedisError(true);
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("RATE_LIMIT_SERVICE_UNAVAILABLE");
      expect(body.outcome).toBe("not_executed");
    });

    it("503 RELAYER_INSUFFICIENT_GAS emits outcome: 'not_executed'", async () => {
      mockRelayerBalance = ethers.parseEther("0.0001");
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("RELAYER_INSUFFICIENT_GAS");
      expect(body.outcome).toBe("not_executed");
    });

    it("503 STORE_UNAVAILABLE during reserveSaleConcurrencySafe emits outcome: 'not_executed'", async () => {
      dbHooks.reserveOutcome = "THROW_STORE_UNAVAILABLE";
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("STORE_UNAVAILABLE");
      expect(body.outcome).toBe("not_executed");
    });

    it("503 STORE_UNAVAILABLE when withRelayerLock fails before callback emits outcome: 'not_executed'", async () => {
      dbHooks.withRelayerLockMode = "THROW_PRE_CALLBACK";
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("STORE_UNAVAILABLE");
      expect(body.outcome).toBe("not_executed");
    });

    it("409 UNIT_SALE_IN_PROGRESS from another terminal (isSameKey: false) emits outcome: 'not_executed'", async () => {
      dbHooks.reserveOutcome = "CONFLICT_OTHER_KEY";
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(409);
      expect(body.error).toBe("UNIT_SALE_IN_PROGRESS");
      expect(body.outcome).toBe("not_executed");
    });
  });

  describe("2. Relayer submit failures (broadcastStarted === true) omit outcome", () => {
    it("direct markAsSold rejection inside withRelayerLock omits outcome", async () => {
      mockMarkAsSoldError = new Error("RPC timeout while submitting tx");
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body.error).toBe("TRANSACTION_FAILED");
      expect(body.outcome).toBeUndefined();
    });

    it("forwarder execute rejection inside withRelayerLock omits outcome", async () => {
      mockForwarderExecuteError = new Error("Forwarder RPC dropped after send");
      const res = await posSellPost(
        buildSellRequest({
          body: {
            unitId: 1,
            quantity: 10,
            forwardRequest: {
              from: RELAYER_ADDR,
              to: "0x1111111111111111111111111111111111111111",
              value: 0,
              gas: 500000,
              nonce: 0,
              deadline: Math.floor(Date.now() / 1000) + 600,
              data: "0x",
              signature: "0x1234",
            },
          },
        })
      );
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body.error).toBe("TRANSACTION_FAILED");
      expect(body.outcome).toBeUndefined();
    });

    it("withRelayerLock converting RPC error to DurableStoreUnavailable omits outcome", async () => {
      dbHooks.withRelayerLockMode = "THROW_POST_CALLBACK";
      mockMarkAsSoldError = new Error("Upstream RPC socket hang up");
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("STORE_UNAVAILABLE");
      expect(body.outcome).toBeUndefined();
    });
  });

  describe("3. Receipt wait / revert (txBroadcasted === true) omit outcome", () => {
    it("on-chain receipt status 0 (ON_CHAIN_REVERT) omits outcome", async () => {
      mockReceiptResult = { status: 0, blockNumber: 123456, logs: [] };
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body.error).toBe("ON_CHAIN_REVERT");
      expect(body.outcome).toBeUndefined();
    });

    it("mined receipt missing UnitSold event omits outcome", async () => {
      mockReceiptResult = { status: 1, blockNumber: 123456, logs: [] };
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body.error).toBe("ON_CHAIN_REVERT");
      expect(body.outcome).toBeUndefined();
    });
  });

  describe("4. Post-broadcast DB errors (txBroadcasted === true) omit outcome", () => {
    it("recordSaleSubmitted throwing DurableStoreUnavailable omits outcome", async () => {
      dbHooks.recordSaleSubmittedError = new DurableStoreUnavailable("DB write failed after broadcast");
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("STORE_UNAVAILABLE");
      expect(body.outcome).toBeUndefined();
    });

    it("recordSaleCompleted throwing DurableStoreUnavailable omits outcome", async () => {
      dbHooks.recordSaleCompletedError = new DurableStoreUnavailable("DB update failed after mining");
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("STORE_UNAVAILABLE");
      expect(body.outcome).toBeUndefined();
    });

    it("recordSaleFailed throwing after reverted receipt omits outcome", async () => {
      mockReceiptResult = { status: 0, blockNumber: 123456, logs: [] };
      dbHooks.recordSaleFailedError = new Error("DB error recording revert");
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body.error).toBe("ON_CHAIN_REVERT");
      expect(body.outcome).toBeUndefined();
    });
  });

  describe("5. Replays of SUBMITTED / PENDING rows omit outcome", () => {
    it("409 UNIT_SALE_IN_PROGRESS with isSameKey: true omits outcome", async () => {
      dbHooks.reserveOutcome = "CONFLICT_SAME_KEY";
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(409);
      expect(body.error).toBe("UNIT_SALE_IN_PROGRESS");
      expect(body.outcome).toBeUndefined();
    });

    it("409 TRANSACTION_IN_PROGRESS on SUBMITTED replay without receipt omits outcome", async () => {
      dbHooks.reserveOutcome = "REPLAY_SUBMITTED";
      mockReplayReceiptResult = null;
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(409);
      expect(body.error).toBe("TRANSACTION_IN_PROGRESS");
      expect(body.outcome).toBeUndefined();
    });

    it("500 TRANSACTION_REVERTED on SUBMITTED replay with reverted receipt omits outcome", async () => {
      dbHooks.reserveOutcome = "REPLAY_SUBMITTED";
      mockReplayReceiptResult = { status: 0, blockNumber: 123456, logs: [] };
      const res = await posSellPost(buildSellRequest({}));
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body.error).toBe("TRANSACTION_REVERTED");
      expect(body.outcome).toBeUndefined();
    });
  });
});
