import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import {
  registerTenantInMemory,
  hashApiKey,
  checkTenantDailyQuota,
  resetTenantQuotaMemory,
} from "../src/lib/tenantAuth";
import {
  resetRateLimitStore,
  checkVendorDailyQuota,
} from "../src/lib/rateLimit";
import { resetInMemorySales } from "../src/lib/db";
import { POST as posSellPost } from "../src/app/api/pos/sell/route";

const TEST_TENANT_ID = "tenant-quota-policy-test";
const TEST_API_KEY = "quota-test-key-2026";
const TEST_PHARMACY_ADDR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const RELAYER_ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

// Register tenant with 5 tx daily quota
registerTenantInMemory({
  id: TEST_TENANT_ID,
  name: "Quota Policy Hospital",
  apiKeyHash: hashApiKey(TEST_API_KEY),
  tier: "enterprise",
  dailyQuota: 5,
  allowedVendors: [TEST_PHARMACY_ADDR.toLowerCase(), RELAYER_ADDR.toLowerCase()],
  status: "active",
});

let mockUnitDetails = {
  currentOwner: RELAYER_ADDR,
  quantity: BigInt(10),
  status: 0,
};

let mockStaticCallReverts = false;
let mockForwarderStaticCallReverts = false;
let mockTxRevertsOnChain = false;
let mockBroadcastFails = false;

let mockTx = {
  hash: "0x1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff",
  wait: vi.fn(),
};

vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: () => {
      const contract: any = {
        getUnitDetails: vi.fn().mockImplementation(() => Promise.resolve(mockUnitDetails)),
        isDispenser: vi.fn().mockResolvedValue(true),
        markAsSold: Object.assign(
          vi.fn().mockImplementation(() => {
            if (mockBroadcastFails) {
              return Promise.reject(new Error("RPC network dropped before broadcast"));
            }
            return Promise.resolve(mockTx);
          }),
          {
            staticCall: vi.fn().mockImplementation(() => {
              if (mockStaticCallReverts) {
                return Promise.reject(new Error("Unit already sold or custody violation"));
              }
              return Promise.resolve(undefined);
            }),
          }
        ),
      };
      return contract;
    },
    getPharmaTreeForwarderContract: () => {
      return {
        verify: vi.fn().mockResolvedValue(true),
        execute: Object.assign(
          vi.fn().mockResolvedValue(mockTx),
          {
            staticCall: vi.fn().mockImplementation(() => {
              if (mockForwarderStaticCallReverts) {
                return Promise.reject(new Error("Forwarder call reverted: not approved"));
              }
              return Promise.resolve(undefined);
            }),
          }
        ),
      };
    },
  };
});

// Mock rpc provider to control getBalance and getTransactionCount
vi.mock("@/lib/rpc", () => {
  return {
    readonlyProvider: {
      getBalance: vi.fn().mockResolvedValue(ethers.parseEther("1.0")),
      getTransactionCount: vi.fn().mockResolvedValue(10),
      call: vi.fn(),
      getBlockNumber: vi.fn().mockResolvedValue(1000000),
    },
    getReadonlyProvider: () => ({
      getBalance: vi.fn().mockResolvedValue(ethers.parseEther("1.0")),
      getTransactionCount: vi.fn().mockResolvedValue(10),
      call: vi.fn(),
      getBlockNumber: vi.fn().mockResolvedValue(1000000),
    }),
  };
});

describe("Step 1.9: Correct Quota Accounting (SEC-P2-012)", () => {
  const origEnv = process.env.NODE_ENV;
  const origRelayerKey = process.env.RELAYER_PRIVATE_KEY;
  const origSandbox = process.env.DEMO_SANDBOX_ENABLED;

  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.DEMO_SANDBOX_ENABLED = "false";
    // Hardhat test key 0 (relayer)
    process.env.RELAYER_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    resetTenantQuotaMemory();
    resetRateLimitStore();
    resetInMemorySales();

    registerTenantInMemory({
      id: TEST_TENANT_ID,
      name: "Quota Policy Hospital",
      apiKeyHash: hashApiKey(TEST_API_KEY),
      tier: "enterprise",
      dailyQuota: 5,
      allowedVendors: [TEST_PHARMACY_ADDR.toLowerCase(), RELAYER_ADDR.toLowerCase()],
      status: "active",
    });

    mockStaticCallReverts = false;
    mockForwarderStaticCallReverts = false;
    mockTxRevertsOnChain = false;
    mockBroadcastFails = false;
    mockUnitDetails = {
      currentOwner: RELAYER_ADDR,
      quantity: BigInt(10),
      status: 0,
    };
    const unitSoldTopic = ethers.id("UnitSold(uint256,address)");
    mockTx = {
      hash: "0x1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff",
      wait: vi.fn().mockImplementation(() => {
        if (mockTxRevertsOnChain) {
          return Promise.resolve({ status: 0, blockNumber: 123456 });
        }
        return Promise.resolve({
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
        });
      }),
    };
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
    if (origRelayerKey) process.env.RELAYER_PRIVATE_KEY = origRelayerKey;
    else delete process.env.RELAYER_PRIVATE_KEY;
    if (origSandbox) process.env.DEMO_SANDBOX_ENABLED = origSandbox;
    else delete process.env.DEMO_SANDBOX_ENABLED;
    resetTenantQuotaMemory();
    resetRateLimitStore();
    resetInMemorySales();

    registerTenantInMemory({
      id: TEST_TENANT_ID,
      name: "Quota Policy Hospital",
      apiKeyHash: hashApiKey(TEST_API_KEY),
      tier: "enterprise",
      dailyQuota: 5,
      allowedVendors: [TEST_PHARMACY_ADDR.toLowerCase(), RELAYER_ADDR.toLowerCase()],
      status: "active",
    });
  });

  describe("Failure Mode 1: Static Simulation Revert (Client Error)", () => {
    it("should refund quota when staticCall simulation reverts before broadcast", async () => {
      const ip = "198.51.100.5";
      // 1. Initial quota check
      const initialQuota = await checkTenantDailyQuota(TEST_TENANT_ID, 5, ip);
      expect(initialQuota.count).toBe(1);
      expect(initialQuota.remaining).toBe(4);

      // Configure staticCall to revert
      mockStaticCallReverts = true;

      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "x-vercel-forwarded-for": ip,
        },
        body: JSON.stringify({
          unitId: 1,
          quantity: 10,
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toBe("SIMULATION_REVERTED");

      // Verify that tenant quota was refunded back to initial count (1)
      const afterQuota = await checkTenantDailyQuota(TEST_TENANT_ID, 5, ip);
      // Because checkTenantDailyQuota increments on check, count is 2 (1 initial + 1 check),
      // proving that posSellPost's attempt was refunded!
      expect(afterQuota.count).toBe(2);
      expect(afterQuota.remaining).toBe(3);
    });

    it("should refund both tenant and vendor quota when forwardRequest simulation reverts", async () => {
      const ip = "198.51.100.6";
      const vendor = RELAYER_ADDR.toLowerCase();
      // Verify initial vendor quota
      const vInitial = await checkVendorDailyQuota(vendor, 50);
      expect(vInitial.allowed).toBe(true);
      expect(vInitial.count).toBe(1);

      mockForwarderStaticCallReverts = true;

      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "x-vercel-forwarded-for": ip,
        },
        body: JSON.stringify({
          unitId: 1,
          quantity: 10,
          forwardRequest: {
            from: RELAYER_ADDR,
            to: "0x1111111111111111111111111111111111111111",
            value: 0,
            gas: 500000,
            nonce: 0,
            deadline: Math.floor(Date.now() / 1000) + 3600,
            data: "0x",
            signature: "0x1234",
          },
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toBe("SIMULATION_REVERTED");

      // Verify vendor quota was refunded: 1 (vInitial) + 1 (posSell increment) - 1 (posSell refund) + 1 (this check) = 2
      const vAfter = await checkVendorDailyQuota(vendor, 50);
      expect(vAfter.count).toBe(2);

      // Verify tenant quota was refunded: 1 (posSell increment) - 1 (posSell refund) + 1 (this check) = 1
      const tAfter = await checkTenantDailyQuota(TEST_TENANT_ID, 5, ip);
      expect(tAfter.count).toBe(1);
    });
  });

  describe("Failure Mode 2: Pre-Broadcast Infrastructure Failure (RPC error / starve)", () => {
    it("should refund quota when RPC connection drops before broadcast", async () => {
      const ip = "198.51.100.7";
      mockBroadcastFails = true;

      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "x-vercel-forwarded-for": ip,
        },
        body: JSON.stringify({
          unitId: 1,
          quantity: 10,
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(500);
      const data = await res.json();
      expect(data.error).toBe("TRANSACTION_FAILED");

      // Verify that tenant quota was refunded: posSellPost incremented to 1, then refunded to 0,
      // and this check increments from 0 to 1!
      const q = await checkTenantDailyQuota(TEST_TENANT_ID, 5, ip);
      expect(q.count).toBe(1);
      expect(q.remaining).toBe(4);
    });
  });

  describe("Failure Mode 3: On-Chain Revert After Broadcast (Relayer burned gas)", () => {
    it("should NOT refund quota when transaction was broadcast to mempool but reverted on-chain", async () => {
      const ip = "198.51.100.8";
      mockTxRevertsOnChain = true;

      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "x-vercel-forwarded-for": ip,
        },
        body: JSON.stringify({
          unitId: 1,
          quantity: 10,
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(500);
      const data = await res.json();
      expect(data.error).toBe("ON_CHAIN_REVERT");

      // Verify quota was NOT refunded: 1 consumed by the reverted broadcast + 1 from this check = 2
      const q = await checkTenantDailyQuota(TEST_TENANT_ID, 5, ip);
      expect(q.count).toBe(2);
      expect(q.remaining).toBe(3);
    });
  });

  describe("Success Mode 4: Transaction Broadcast & Confirmed", () => {
    it("should retain consumed quota on successful sale confirmation", async () => {
      const ip = "198.51.100.9";
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "x-vercel-forwarded-for": ip,
        },
        body: JSON.stringify({
          unitId: 1,
          quantity: 10,
        }),
      });

      const res = await posSellPost(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.txHash).toBe(mockTx.hash);

      // Verify quota was consumed and remains consumed: 1 from sale + 1 from check = 2
      const q = await checkTenantDailyQuota(TEST_TENANT_ID, 5, ip);
      expect(q.count).toBe(2);
      expect(q.remaining).toBe(3);
    });
  });
});
