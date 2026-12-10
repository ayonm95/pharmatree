import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import crypto from "crypto";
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
  resetInMemorySeals,
  resetInMemorySealAttempts,
  setMockNeonPool,
} from "../src/lib/db";
import {
  setMockV3Pool,
  computePayloadHash,
} from "../src/lib/v3/db";
import {
  V3RelayerError,
  v3Interface,
  MANUFACTURER_ROLE,
  HANDLER_ROLE,
  DISPENSER_ROLE,
  QA_ROLE,
  BoxStatus,
  UnitStatus,
  BatchStatus,
} from "../src/lib/v3/pharmaTreeV3";

// ---- Mock State & Spies (hoisted for vi.mock factories) ----
const {
  mfrWallet,
  handlerWallet,
  dispenserWallet,
  qaWallet,
  relayerWallet,
  outsiderWallet,
  TEST_CONTRACT,
  TEST_FORWARDER,
  TEST_CHAIN_ID,
  mockState,
  mockProvider,
} = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ethers: E } = require("ethers");
  const stateObj = {
    roles: new Map<string, Set<string>>(),
    batches: new Map<number, any>(),
    boxes: new Map<string, any>(),
    units: new Map<string, any>(),
    boxMembers: new Map<string, Set<string>>(),
    operations: new Map<string, any>(),
    sessions: new Map<string, any>(),
    receipts: new Map<string, any>(),
    relayerBalanceWei: E.parseEther("0.5"),
    submitImpl: null as ((opts: any) => Promise<any>) | null,
    throwDbUnavailable: false,
    rollbackCalls: [] as any[],
    incidents: [] as any[],
  };
  return {
    mfrWallet: E.Wallet.createRandom(),
    handlerWallet: E.Wallet.createRandom(),
    dispenserWallet: E.Wallet.createRandom(),
    qaWallet: E.Wallet.createRandom(),
    relayerWallet: E.Wallet.createRandom(),
    outsiderWallet: E.Wallet.createRandom(),
    TEST_CONTRACT: "0x1111111111111111111111111111111111111111",
    TEST_FORWARDER: "0x2222222222222222222222222222222222222222",
    TEST_CHAIN_ID: 31337,
    mockState: stateObj,
    mockProvider: {
      getTransactionReceipt: async (txHash: string) =>
        stateObj.receipts.get(txHash.toLowerCase()) ?? null,
      getBalance: async () => stateObj.relayerBalanceWei,
      getBlockNumber: async () => 100,
    },
  };
});

vi.mock("@/lib/rpc", () => ({
  getReadonlyProvider: () => mockProvider,
  readonlyProvider: mockProvider,
}));

vi.mock("@/lib/v3/contractConfig", () => ({
  getContractVersion: () => "v3",
  isV3Enabled: () => true,
  getChainId: () => TEST_CHAIN_ID,
  getV3ContractAddress: () => TEST_CONTRACT,
  getForwarderAddress: () => TEST_FORWARDER,
  getV3DeploymentBlock: () => 1,
  getV3SafeAdminAddress: () => "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811",
  getV3RoleActors: () => ({
    manufacturer: mfrWallet.address,
    handler: handlerWallet.address,
    dispenser: dispenserWallet.address,
    qa: qaWallet.address,
  }),
}));

vi.mock("@/lib/v3/pharmaTreeV3", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    hasV3Role: vi.fn(async (role: string, account: string) => {
      const set = mockState.roles.get(account.toLowerCase());
      return Boolean(set && set.has(role));
    }),
    fetchBatchInfo: vi.fn(async (batchId: number) => {
      const b = mockState.batches.get(Number(batchId));
      if (!b) {
        return {
          gtinHash: ethers.ZeroHash,
          lotHash: ethers.ZeroHash,
          manufacturer: ethers.ZeroAddress.toLowerCase(),
          expiry: 0,
          status: BatchStatus.Open,
          recalled: false,
          declaredCount: 0,
          registeredCount: 0,
          activeCount: 0,
          soldCount: 0,
          quarantinedCount: 0,
          recallClearPending: false,
          recallClearAfter: 0,
        };
      }
      return b;
    }),
    fetchBoxInfo: vi.fn(async (boxId: string | bigint) => {
      const box = mockState.boxes.get(String(boxId));
      if (!box) {
        return {
          owner: ethers.ZeroAddress.toLowerCase(),
          intendedReceiver: ethers.ZeroAddress.toLowerCase(),
          batchId: 0,
          memberCount: 0,
          status: BoxStatus.None,
          preShipStatus: BoxStatus.None,
          receiveNonce: BigInt(0),
          parentBoxId: "0",
        };
      }
      return box;
    }),
    fetchUnitInfo: vi.fn(async (unitHash: string) => {
      const u = mockState.units.get(unitHash.toLowerCase());
      if (!u) {
        return {
          batchId: 0,
          owner: ethers.ZeroAddress.toLowerCase(),
          boxId: "0",
          status: UnitStatus.None,
          batchRecalled: false,
          expiry: 0,
        };
      }
      return u;
    }),
    getRelayerWallet: vi.fn(() => relayerWallet),
    getV3ForwarderContract: vi.fn(() => ({
      nonces: vi.fn(async () => BigInt(0)),
      verify: vi.fn(async () => true),
    })),
    submitV3Transaction: vi.fn(async (opts: any) => {
      if (mockState.relayerBalanceWei < actual.MIN_RELAYER_BALANCE_WEI) {
        throw new actual.V3RelayerError(
          "RELAYER_INSUFFICIENT_GAS",
          "Gasless relayer pool depleted below safety threshold (< 0.001 ETH).",
          503,
          "not_executed"
        );
      }
      if (mockState.submitImpl) {
        return mockState.submitImpl(opts);
      }
      const txHash = ethers.keccak256(ethers.toUtf8Bytes(`tx:${Date.now()}:${Math.random()}`));
      if (opts.onSubmitted) {
        await opts.onSubmitted(txHash, 1);
      }
      return {
        txHash,
        blockNumber: 42,
        nonce: 1,
        lowBalanceWarning: false,
        receipt: { blockNumber: 42, status: 1, logs: [] },
      };
    }),
  };
});

vi.mock("@/lib/v3/db", async (importOriginal) => {
  const actual: any = await importOriginal();

  const checkDb = () => {
    if (mockState.throwDbUnavailable) {
      throw new actual.DurableStoreUnavailable("Simulated Postgres outage");
    }
  };

  return {
    ...actual,
    getV3Pool: () => ({}),
    reconcileExpiredOperations: vi.fn(async () => ({ reconciledCount: 0, freedCount: 0 })),
    createOperationOrReplay: vi.fn(async (opts: any) => {
      checkDb();
      const existing = mockState.operations.get(opts.idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== opts.payloadHash) {
          return { outcome: "IDEMPOTENCY_MISMATCH", message: "Payload mismatch" };
        }
        if (existing.status === "MINED") {
          return { outcome: "REPLAY", existingRecord: existing };
        }
        if (existing.status === "PENDING" || existing.status === "SUBMITTED") {
          return { outcome: "IN_FLIGHT_CONFLICT", message: "Same key in flight", isSameKey: true };
        }
      }
      for (const op of mockState.operations.values()) {
        if (
          op.opType === opts.opType &&
          op.targetId === opts.targetId &&
          (op.status === "PENDING" || op.status === "SUBMITTED") &&
          op.idempotencyKey !== opts.idempotencyKey
        ) {
          return {
            outcome: "IN_FLIGHT_CONFLICT",
            message: `Operation ${opts.opType} already in flight for ${opts.targetId}`,
            isSameKey: false,
          };
        }
      }
      const rec = {
        id: mockState.operations.size + 1,
        idempotencyKey: opts.idempotencyKey,
        chainId: opts.chainId,
        contractAddress: opts.contractAddress,
        tenantId: opts.tenantId,
        opType: opts.opType,
        targetId: opts.targetId,
        payloadHash: opts.payloadHash,
        status: "PENDING",
        txHash: null,
        relayerNonce: null,
        responsePayload: null,
        errorMessage: null,
      };
      mockState.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveBoxAddUnits: vi.fn(async (opts: any) => {
      checkDb();
      const existing = mockState.operations.get(opts.idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== opts.payloadHash) {
          return { outcome: "IDEMPOTENCY_MISMATCH", message: "Payload mismatch" };
        }
        if (existing.status === "MINED") {
          return { outcome: "REPLAY", existingRecord: existing };
        }
      }
      for (const uh of opts.unitHashes) {
        for (const [bId, members] of mockState.boxMembers.entries()) {
          if (members.has(uh.toLowerCase())) {
            return {
              outcome: "IN_FLIGHT_CONFLICT",
              message: `Unit ${uh} already claimed by box ${bId}`,
              reason: "UNIT_ALREADY_IN_BOX",
              isSameKey: false,
            };
          }
        }
      }
      const rec = {
        id: mockState.operations.size + 1,
        idempotencyKey: opts.idempotencyKey,
        chainId: opts.chainId,
        contractAddress: opts.contractAddress,
        tenantId: opts.tenantId,
        opType: "ADD_UNITS",
        targetId: opts.boxId,
        payloadHash: opts.payloadHash,
        status: "PENDING",
        txHash: null,
        responsePayload: null,
        errorMessage: null,
      };
      mockState.operations.set(opts.idempotencyKey, rec);
      const set = mockState.boxMembers.get(opts.boxId) || new Set<string>();
      for (const uh of opts.unitHashes) set.add(uh.toLowerCase());
      mockState.boxMembers.set(opts.boxId, set);
      return { outcome: "ACQUIRED", operation: rec, claimedMembers: opts.unitHashes };
    }),
    rollbackBoxAddUnits: vi.fn(async (opts: any) => {
      mockState.rollbackCalls.push(opts);
      const op = mockState.operations.get(opts.idempotencyKey);
      if (op) {
        const set = mockState.boxMembers.get(op.targetId);
        if (set) set.clear();
        if (opts.errorMessage) {
          op.status = "FAILED";
          op.errorMessage = opts.errorMessage;
        } else {
          mockState.operations.delete(opts.idempotencyKey);
        }
      }
    }),
    reserveShipBox: vi.fn(async (opts: any) => {
      checkDb();
      const boxMembers = mockState.boxMembers.get(opts.boxId) || new Set<string>();
      for (const op of mockState.operations.values()) {
        if (
          op.opType === "SELL" &&
          (op.status === "PENDING" || op.status === "SUBMITTED") &&
          boxMembers.has(op.targetId)
        ) {
          return {
            outcome: "IN_FLIGHT_CONFLICT",
            message: `Member unit ${op.targetId} has active SELL in flight`,
            reason: "MEMBER_UNIT_OP_IN_FLIGHT",
            isSameKey: false,
          };
        }
      }
      const rec = {
        id: mockState.operations.size + 1,
        idempotencyKey: opts.idempotencyKey,
        chainId: opts.chainId,
        contractAddress: opts.contractAddress,
        tenantId: opts.tenantId,
        opType: "SHIP",
        targetId: opts.boxId,
        payloadHash: opts.payloadHash,
        status: "PENDING",
        txHash: null,
        responsePayload: null,
      };
      mockState.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveSellUnit: vi.fn(async (opts: any) => {
      checkDb();
      const existing = mockState.operations.get(opts.idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== opts.payloadHash) {
          return { outcome: "IDEMPOTENCY_MISMATCH", message: "Payload mismatch" };
        }
        if (existing.status === "MINED") {
          return { outcome: "REPLAY", existingRecord: existing };
        }
        if (existing.status === "PENDING" || existing.status === "SUBMITTED") {
          return { outcome: "IN_FLIGHT_CONFLICT", message: "Same key in flight", isSameKey: true };
        }
      }
      for (const op of mockState.operations.values()) {
        if (
          op.opType === "SELL" &&
          op.targetId === opts.unitHash &&
          (op.status === "PENDING" || op.status === "SUBMITTED")
        ) {
          return {
            outcome: "IN_FLIGHT_CONFLICT",
            message: "Unit sale already in flight",
            reason: "UNIT_OP_IN_FLIGHT",
            isSameKey: false,
          };
        }
      }
      const rec = {
        id: mockState.operations.size + 1,
        idempotencyKey: opts.idempotencyKey,
        chainId: opts.chainId,
        contractAddress: opts.contractAddress,
        tenantId: opts.tenantId,
        opType: "SELL",
        targetId: opts.unitHash,
        payloadHash: opts.payloadHash,
        status: "PENDING",
        txHash: null,
        responsePayload: null,
      };
      mockState.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    markOperationSubmitted: vi.fn(async (key: string, txHash: string, nonce?: number) => {
      const op = mockState.operations.get(key);
      if (op) {
        op.status = "SUBMITTED";
        op.txHash = txHash.toLowerCase();
        op.relayerNonce = nonce ?? null;
      }
      return op || null;
    }),
    markOperationMined: vi.fn(async (key: string, txHash: string, payload: any) => {
      const op = mockState.operations.get(key);
      if (op) {
        op.status = "MINED";
        op.txHash = txHash.toLowerCase();
        op.responsePayload = payload;
      }
      return op || null;
    }),
    markOperationFailed: vi.fn(async (key: string, msg: string) => {
      const op = mockState.operations.get(key);
      if (op) {
        op.status = "FAILED";
        op.errorMessage = msg;
      }
      return op || null;
    }),
    releasePendingOperation: vi.fn(async (key: string) => {
      const op = mockState.operations.get(key);
      if (op && op.status === "PENDING") {
        mockState.operations.delete(key);
      }
    }),
    getOperationByIdempotencyKey: vi.fn(async (key: string) => {
      checkDb();
      return mockState.operations.get(key) || null;
    }),
    getV3Box: vi.fn(async (_cid: number, _addr: string, boxId: string) => {
      checkDb();
      const b = mockState.boxes.get(String(boxId));
      if (!b) return null;
      return {
        chainId: TEST_CHAIN_ID,
        contractAddress: TEST_CONTRACT,
        boxId: String(boxId),
        parentBoxId: "0",
        sscc: b.sscc ?? null,
        batchId: b.batchId,
        ownerAddress: b.owner,
        intendedReceiver: b.intendedReceiver === ethers.ZeroAddress.toLowerCase() ? null : b.intendedReceiver,
        status:
          b.status === BoxStatus.Shipped
            ? "SHIPPED"
            : b.status === BoxStatus.Received
            ? "RECEIVED"
            : b.status === BoxStatus.Sealed
            ? "SEALED"
            : b.status === BoxStatus.Closed
            ? "CLOSED"
            : "OPEN",
        preShipStatus: null,
        memberCount: b.memberCount,
        receiveNonce: Number(b.receiveNonce || 0),
        updatedBlock: 10,
        updatedAt: new Date().toISOString(),
      };
    }),
    getV3BoxBySscc: vi.fn(async (_cid: number, _addr: string, sscc: string) => {
      checkDb();
      for (const [bId, b] of mockState.boxes.entries()) {
        if (b.sscc === sscc) {
          return {
            chainId: TEST_CHAIN_ID,
            contractAddress: TEST_CONTRACT,
            boxId: bId,
            parentBoxId: "0",
            sscc,
            batchId: b.batchId,
            ownerAddress: b.owner,
            intendedReceiver: b.intendedReceiver,
            status: "OPEN",
            preShipStatus: null,
            memberCount: b.memberCount,
            receiveNonce: 0,
            updatedBlock: 10,
            updatedAt: new Date().toISOString(),
          };
        }
      }
      return null;
    }),
    getV3Batch: vi.fn(async (_cid: number, _addr: string, batchId: number) => {
      const b = mockState.batches.get(Number(batchId));
      return b ? { ...b, batchId } : null;
    }),
    getReceiveSession: vi.fn(async (sessionId: string) => {
      checkDb();
      return mockState.sessions.get(sessionId) || null;
    }),
    getV3BoxActiveMembers: vi.fn(async (_cid: number, _addr: string, boxId: string) => {
      checkDb();
      const set = mockState.boxMembers.get(String(boxId)) || new Set<string>();
      return Array.from(set).map((uh, i) => ({
        id: i + 1,
        chainId: TEST_CHAIN_ID,
        contractAddress: TEST_CONTRACT,
        boxId: String(boxId),
        unitHash: uh,
        active: true,
        addedBlock: 50,
        addedTxHash: "0xabc",
      }));
    }),
    reserveReceiveBox: vi.fn(async (opts: any) => {
      checkDb();
      const existing = mockState.operations.get(opts.idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== opts.payloadHash) {
          return { outcome: "IDEMPOTENCY_MISMATCH", message: "Payload mismatch" };
        }
        if (existing.status === "MINED") {
          return { outcome: "REPLAY", existingRecord: existing };
        }
        if (existing.status === "PENDING" || existing.status === "SUBMITTED") {
          return { outcome: "IN_FLIGHT_CONFLICT", message: "Same key in flight", isSameKey: true };
        }
      }
      const rec = {
        id: mockState.operations.size + 1,
        idempotencyKey: opts.idempotencyKey,
        chainId: opts.chainId,
        contractAddress: opts.contractAddress,
        tenantId: opts.tenantId,
        opType: "RECEIVE",
        targetId: opts.boxId,
        payloadHash: opts.payloadHash,
        status: "PENDING",
        txHash: null,
        responsePayload: null,
      };
      mockState.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    updateReceiveSessionStatus: vi.fn(async (opts: any) => {
      checkDb();
      const s = mockState.sessions.get(opts.sessionId);
      if (!s || s.tenantId !== opts.tenantId) return null;
      if (opts.expectedStatus && s.status !== opts.expectedStatus) return null;
      s.status = opts.status;
      if (opts.txHash) s.txHash = opts.txHash;
      return { ...s };
    }),
    updateSubmittingReceiveSessionByBox: vi.fn(async (opts: any) => {
      checkDb();
      for (const s of mockState.sessions.values()) {
        if (
          s.chainId === opts.chainId &&
          s.contractAddress === opts.contractAddress &&
          s.tenantId === opts.tenantId &&
          s.boxId === opts.boxId &&
          s.status === "SUBMITTING"
        ) {
          s.status = opts.status;
          if (opts.txHash) s.txHash = opts.txHash;
          return { ...s };
        }
      }
      return null;
    }),
    setV3BoxSscc: vi.fn(async (_cid: number, _addr: string, boxId: string, sscc: string) => {
      checkDb();
      const existing = mockState.boxes.get(String(boxId));
      if (existing) {
        existing.sscc = sscc;
        return existing;
      }
      const created = {
        chainId: TEST_CHAIN_ID,
        contractAddress: TEST_CONTRACT,
        boxId: String(boxId),
        parentBoxId: "0",
        sscc,
        batchId: 0,
        owner: mfrWallet.address.toLowerCase(),
        intendedReceiver: ethers.ZeroAddress.toLowerCase(),
        status: BoxStatus.Open,
        preShipStatus: BoxStatus.None,
        memberCount: 0,
        receiveNonce: BigInt(0),
      };
      mockState.boxes.set(String(boxId), created);
      return created;
    }),
  };
});

describe("Milestone M3b: v3 API Security, Fail-Closed Guards, Privacy & Concurrency", () => {
  const tenantAKey = "pt_test_tenant_a_key_123";
  const tenantBKey = "pt_test_tenant_b_key_456";
  const suspendedKey = "pt_test_tenant_suspended_789";

  const unitHash1 = ethers.keccak256(ethers.toUtf8Bytes("PT1:unit-sec-1")).toLowerCase();
  const unitHash2 = ethers.keccak256(ethers.toUtf8Bytes("PT1:unit-sec-2")).toLowerCase();
  const boxId1 = "12345678901234567890";

  let origVercelEnv: string | undefined;
  let origAppEnv: string | undefined;
  let origUpstashUrl: string | undefined;
  let origUpstashToken: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitStore();
    simulateRedisError(false);
    resetTenantQuotaMemory();
    resetInMemorySeals();
    resetInMemorySealAttempts();

    origVercelEnv = process.env.VERCEL_ENV;
    origAppEnv = process.env.APP_ENV;
    origUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
    origUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.APP_ENV = "test";
    delete process.env.VERCEL_ENV;

    mockState.roles.clear();
    mockState.batches.clear();
    mockState.boxes.clear();
    mockState.units.clear();
    mockState.boxMembers.clear();
    mockState.operations.clear();
    mockState.sessions.clear();
    mockState.receipts.clear();
    mockState.relayerBalanceWei = ethers.parseEther("0.5");
    mockState.submitImpl = null;
    mockState.throwDbUnavailable = false;
    mockState.rollbackCalls = [];
    mockState.incidents = [];

    mockState.roles.set(mfrWallet.address.toLowerCase(), new Set([MANUFACTURER_ROLE]));
    mockState.roles.set(handlerWallet.address.toLowerCase(), new Set([HANDLER_ROLE]));
    mockState.roles.set(dispenserWallet.address.toLowerCase(), new Set([HANDLER_ROLE, DISPENSER_ROLE]));
    mockState.roles.set(qaWallet.address.toLowerCase(), new Set([QA_ROLE]));

    registerTenantInMemory({
      id: "tenant-a",
      name: "Tenant A Pharma",
      apiKeyHash: hashApiKey(tenantAKey),
      tier: "enterprise",
      dailyQuota: 1000,
      allowedVendors: [
        mfrWallet.address.toLowerCase(),
        handlerWallet.address.toLowerCase(),
        dispenserWallet.address.toLowerCase(),
        qaWallet.address.toLowerCase(),
      ],
      status: "active",
    });
    registerTenantInMemory({
      id: "tenant-b",
      name: "Tenant B Competitor",
      apiKeyHash: hashApiKey(tenantBKey),
      tier: "starter",
      dailyQuota: 100,
      allowedVendors: [outsiderWallet.address.toLowerCase()],
      status: "active",
    });
    registerTenantInMemory({
      id: "tenant-suspended",
      name: "Suspended Corp",
      apiKeyHash: hashApiKey(suspendedKey),
      tier: "starter",
      dailyQuota: 100,
      allowedVendors: ["*"],
      status: "suspended",
    });

    const futureExpiry = Math.floor(Date.now() / 1000) + 86400 * 365;
    mockState.batches.set(1, {
      gtinHash: ethers.keccak256(ethers.toUtf8Bytes("00300123456789")),
      lotHash: ethers.keccak256(ethers.toUtf8Bytes("LOT-SEC-1")),
      manufacturer: mfrWallet.address.toLowerCase(),
      expiry: futureExpiry,
      status: BatchStatus.Open,
      recalled: false,
      declaredCount: 100,
      registeredCount: 2,
      activeCount: 2,
      soldCount: 0,
      quarantinedCount: 0,
      recallClearPending: false,
      recallClearAfter: 0,
    });

    mockState.boxes.set(boxId1, {
      owner: dispenserWallet.address.toLowerCase(),
      intendedReceiver: ethers.ZeroAddress.toLowerCase(),
      batchId: 1,
      memberCount: 1,
      status: BoxStatus.Received,
      preShipStatus: BoxStatus.Sealed,
      receiveNonce: BigInt(1),
      parentBoxId: "0",
      sscc: "006141410000000018",
    });

    mockState.units.set(unitHash1, {
      batchId: 1,
      owner: dispenserWallet.address.toLowerCase(),
      boxId: boxId1,
      status: UnitStatus.Active,
      batchRecalled: false,
      expiry: futureExpiry,
    });
    mockState.units.set(unitHash2, {
      batchId: 1,
      owner: mfrWallet.address.toLowerCase(),
      boxId: "0",
      status: UnitStatus.Active,
      batchRecalled: false,
      expiry: futureExpiry,
    });
    mockState.boxMembers.set(boxId1, new Set([unitHash1]));
  });

  afterEach(() => {
    simulateRedisError(false);
    setMockNeonPool(null);
    resetInMemorySeals();
    setMockV3Pool(undefined);
    if (origVercelEnv !== undefined) process.env.VERCEL_ENV = origVercelEnv;
    else delete process.env.VERCEL_ENV;
    if (origAppEnv !== undefined) process.env.APP_ENV = origAppEnv;
    else delete process.env.APP_ENV;
    if (origUpstashUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = origUpstashUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (origUpstashToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = origUpstashToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  it("1. Production Upstash guard fails closed (503, outcome: 'not_executed') across v3 POST routes", async () => {
    process.env.VERCEL_ENV = "production";
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    const { POST: sellPost } = await import("../src/app/api/v3/pos/sell/route");
    const { POST: batchPost } = await import("../src/app/api/v3/manufacturer/batches/route");
    const { POST: addUnitsPost } = await import("../src/app/api/v3/boxes/[boxId]/add-units/route");
    const { POST: quarantinePost } = await import("../src/app/api/v3/qa/quarantine/route");

    const r1 = await sellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey },
        body: JSON.stringify({ unitHash: unitHash1 }),
      })
    );
    expect(r1.status).toBe(503);
    const j1 = await r1.json();
    expect(j1.error).toBe("SPONSORED_TX_DISABLED");
    expect(j1.outcome).toBe("not_executed");

    const r2 = await batchPost(
      new NextRequest("http://localhost:3000/api/v3/manufacturer/batches", {
        method: "POST",
        body: JSON.stringify({}),
      })
    );
    expect(r2.status).toBe(503);
    expect((await r2.json()).outcome).toBe("not_executed");

    const r3 = await addUnitsPost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId1}/add-units`, {
        method: "POST",
        body: JSON.stringify({ unitHashes: [unitHash2] }),
      }),
      { params: Promise.resolve({ boxId: boxId1 }) }
    );
    expect(r3.status).toBe(503);
    expect((await r3.json()).outcome).toBe("not_executed");

    const r4 = await quarantinePost(
      new NextRequest("http://localhost:3000/api/v3/qa/quarantine", {
        method: "POST",
        body: JSON.stringify({}),
      })
    );
    expect(r4.status).toBe(503);
    expect((await r4.json()).outcome).toBe("not_executed");
  });

  it("2. Redis failure returns 503 RATE_LIMIT_SERVICE_UNAVAILABLE (failClosed: true, outcome: 'not_executed')", async () => {
    simulateRedisError(true);
    const { POST: sellPost } = await import("../src/app/api/v3/pos/sell/route");

    const res = await sellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey },
        body: JSON.stringify({ unitHash: unitHash1 }),
      })
    );
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toBe("RATE_LIMIT_SERVICE_UNAVAILABLE");
    expect(json.outcome).toBe("not_executed");
  });

  it("3. IP rate limit exceedance returns 429 RATE_LIMITED with outcome: 'not_executed'", async () => {
    const { POST: sealPost } = await import("../src/app/api/v3/boxes/[boxId]/seal/route");
    let lastRes: Response | null = null;
    for (let i = 0; i < 31; i++) {
      lastRes = await sealPost(
        new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId1}/seal`, {
          method: "POST",
          headers: { "x-forwarded-for": "198.51.100.77" },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ boxId: boxId1 }) }
      );
    }
    expect(lastRes?.status).toBe(429);
    const json = await lastRes!.json();
    expect(json.error).toBe("RATE_LIMITED");
    expect(json.outcome).toBe("not_executed");
  });

  it("4. Tenant authentication rejects missing, invalid, and suspended keys with 401 and outcome: 'not_executed'", async () => {
    const { POST: sellPost } = await import("../src/app/api/v3/pos/sell/route");

    const missingRes = await sellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        body: JSON.stringify({ unitHash: unitHash1 }),
      })
    );
    expect(missingRes.status).toBe(401);
    const missingJson = await missingRes.json();
    expect(missingJson.error).toBe("MISSING_TENANT_KEY");
    expect(missingJson.outcome).toBe("not_executed");

    const invalidRes = await sellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: { "x-tenant-key": "pt_bogus_key" },
        body: JSON.stringify({ unitHash: unitHash1 }),
      })
    );
    expect(invalidRes.status).toBe(401);
    expect((await invalidRes.json()).error).toBe("INVALID_TENANT_KEY");

    const suspRes = await sellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: { authorization: `Bearer ${suspendedKey}` },
        body: JSON.stringify({ unitHash: unitHash1 }),
      })
    );
    expect(suspRes.status).toBe(401);
    const suspJson = await suspRes.json();
    expect(suspJson.error).toBe("TENANT_SUSPENDED");
    expect(suspJson.outcome).toBe("not_executed");
  });

  it("5. Role & tenant.allowedVendors guards return 403 with outcome: 'not_executed'", async () => {
    const { POST: sellPost } = await import("../src/app/api/v3/pos/sell/route");
    const { POST: quarantinePost } = await import("../src/app/api/v3/qa/quarantine/route");

    // Tenant B does not allow dispenserWallet in allowedVendors
    const vendorDenied = await sellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantBKey,
          "idempotency-key": "vendor-denied-1",
        },
        body: JSON.stringify({
          unitHash: unitHash1,
          vendorAddress: dispenserWallet.address,
        }),
      })
    );
    expect(vendorDenied.status).toBe(403);
    const vJson = await vendorDenied.json();
    expect(vJson.error).toBe("UNAUTHORIZED_TENANT_VENDOR");
    expect(vJson.outcome).toBe("not_executed");

    // mfrWallet is in tenant-a allowedVendors, but lacks QA_ROLE on-chain
    const roleDenied = await quarantinePost(
      new NextRequest("http://localhost:3000/api/v3/qa/quarantine", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "role-denied-1",
        },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          unitHashes: [unitHash1],
          reason: "Test",
        }),
      })
    );
    expect(roleDenied.status).toBe(403);
    const rJson = await roleDenied.json();
    expect(rJson.error).toBe("UNAUTHORIZED_ROLE");
    expect(rJson.outcome).toBe("not_executed");
  });

  it("6. Enforces required Idempotency-Key (400) and rejects payload mismatch (422, outcome: 'not_executed')", async () => {
    const { POST: batchPost } = await import("../src/app/api/v3/manufacturer/batches/route");

    const noKeyRes = await batchPost(
      new NextRequest("http://localhost:3000/api/v3/manufacturer/batches", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          gtin: "00300123456789",
          lot: "LOT-1",
          expiry: Math.floor(Date.now() / 1000) + 86400,
          declaredCount: 10,
        }),
      })
    );
    expect(noKeyRes.status).toBe(400);
    const noKeyJson = await noKeyRes.json();
    expect(noKeyJson.error).toBe("MISSING_IDEMPOTENCY_KEY");
    expect(noKeyJson.outcome).toBe("not_executed");

    // Pre-seed MINED operation for key "idem-mismatch-1"
    const scoped = "tenant-a:idem-mismatch-1";
    mockState.operations.set(scoped, {
      id: 99,
      idempotencyKey: scoped,
      chainId: TEST_CHAIN_ID,
      contractAddress: TEST_CONTRACT,
      tenantId: "tenant-a",
      opType: "CREATE_BATCH",
      targetId: "batch-target",
      payloadHash: computePayloadHash({ different: true }),
      status: "MINED",
      txHash: "0xabc",
      responsePayload: { success: true },
    });

    const mismatchRes = await batchPost(
      new NextRequest("http://localhost:3000/api/v3/manufacturer/batches", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "idem-mismatch-1",
        },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          gtin: "00300123456789",
          lot: "LOT-1",
          expiry: Math.floor(Date.now() / 1000) + 86400,
          declaredCount: 10,
        }),
      })
    );
    expect(mismatchRes.status).toBe(422);
    const misJson = await mismatchRes.json();
    expect(misJson.error).toBe("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH");
    expect(misJson.outcome).toBe("not_executed");
  });

  it("7. Relayer balance < 0.001 ETH fails closed (503, outcome: 'not_executed') and rolls back pre-claimed box members", async () => {
    mockState.relayerBalanceWei = ethers.parseEther("0.0005");
    mockState.boxes.set("7777", {
      owner: mfrWallet.address.toLowerCase(),
      intendedReceiver: ethers.ZeroAddress.toLowerCase(),
      batchId: 0,
      memberCount: 0,
      status: BoxStatus.Open,
      preShipStatus: BoxStatus.None,
      receiveNonce: BigInt(0),
      parentBoxId: "0",
    });

    const { POST: addUnitsPost } = await import("../src/app/api/v3/boxes/[boxId]/add-units/route");
    const calldata = v3Interface.encodeFunctionData("addUnits", [BigInt("7777"), [unitHash2]]);
    const fwdReq = {
      from: mfrWallet.address,
      to: TEST_CONTRACT,
      value: 0,
      gas: 300000,
      nonce: 0,
      deadline: Math.floor(Date.now() / 1000) + 600,
      data: calldata,
      signature: "0x1234",
    };

    const res = await addUnitsPost(
      new NextRequest("http://localhost:3000/api/v3/boxes/7777/add-units", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "low-bal-add-1",
        },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          unitHashes: [unitHash2],
          forwardRequest: fwdReq,
        }),
      }),
      { params: Promise.resolve({ boxId: "7777" }) }
    );

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toBe("RELAYER_INSUFFICIENT_GAS");
    expect(json.outcome).toBe("not_executed");
    expect(mockState.rollbackCalls.length).toBe(1);
    expect(mockState.boxMembers.get("7777")?.size ?? 0).toBe(0);
  });

  it("8. Pre-broadcast staticCall revert returns 400 outcome: 'not_executed' and rolls back pre-claimed v3_box_members", async () => {
    mockState.submitImpl = async () => {
      throw new V3RelayerError(
        "SIMULATION_REVERTED",
        "Pre-execution staticCall reverted: UnitAlreadyBoxed",
        400,
        "not_executed"
      );
    };
    mockState.boxes.set("8888", {
      owner: mfrWallet.address.toLowerCase(),
      intendedReceiver: ethers.ZeroAddress.toLowerCase(),
      batchId: 0,
      memberCount: 0,
      status: BoxStatus.Open,
      preShipStatus: BoxStatus.None,
      receiveNonce: BigInt(0),
      parentBoxId: "0",
    });

    const { POST: addUnitsPost } = await import("../src/app/api/v3/boxes/[boxId]/add-units/route");
    const calldata = v3Interface.encodeFunctionData("addUnits", [BigInt("8888"), [unitHash2]]);

    const res = await addUnitsPost(
      new NextRequest("http://localhost:3000/api/v3/boxes/8888/add-units", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "sim-revert-add-1",
        },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          unitHashes: [unitHash2],
          forwardRequest: {
            from: mfrWallet.address,
            to: TEST_CONTRACT,
            value: 0,
            gas: 300000,
            nonce: 0,
            deadline: Math.floor(Date.now() / 1000) + 600,
            data: calldata,
            signature: "0x1234",
          },
        }),
      }),
      { params: Promise.resolve({ boxId: "8888" }) }
    );

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("SIMULATION_REVERTED");
    expect(json.outcome).toBe("not_executed");
    expect(mockState.rollbackCalls.length).toBe(1);
    expect(mockState.boxMembers.get("8888")?.size ?? 0).toBe(0);
  });

  it("9. Durable store outage returns 503 STORE_UNAVAILABLE with outcome: 'not_executed'", async () => {
    mockState.throwDbUnavailable = true;
    const { POST: sellPost } = await import("../src/app/api/v3/pos/sell/route");

    const res = await sellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "db-down-1",
        },
        body: JSON.stringify({
          vendorAddress: dispenserWallet.address,
          unitHash: unitHash1,
        }),
      })
    );

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toBe("STORE_UNAVAILABLE");
    expect(json.outcome).toBe("not_executed");
  });

  it("10. Post-broadcast timeout returns outcome: 'unknown', never confirms, and resolves via GET /api/v3/operations/[key]", async () => {
    const pendingTxHash = ethers.keccak256(ethers.toUtf8Bytes("pending-sell-tx")).toLowerCase();
    mockState.submitImpl = async (opts: any) => {
      await opts.onSubmitted(pendingTxHash, 7);
      throw new Error("RPC wait timeout exceeded");
    };

    const { POST: sellPost } = await import("../src/app/api/v3/pos/sell/route");
    const { GET: opGet } = await import("../src/app/api/v3/operations/[idempotencyKey]/route");

    const calldata = v3Interface.encodeFunctionData("sellUnit", [unitHash1]);
    const res = await sellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "timeout-sell-1",
        },
        body: JSON.stringify({
          vendorAddress: dispenserWallet.address,
          unitHash: unitHash1,
          forwardRequest: {
            from: dispenserWallet.address,
            to: TEST_CONTRACT,
            value: 0,
            gas: 300000,
            nonce: 0,
            deadline: Math.floor(Date.now() / 1000) + 600,
            data: calldata,
            signature: "0x1234",
          },
        }),
      })
    );

    expect(res.status).toBe(504);
    const timeoutJson = await res.json();
    expect(timeoutJson.success).toBe(false);
    expect(timeoutJson.outcome).toBe("unknown");
    expect(timeoutJson.txHash).toBe(pendingTxHash);

    // Cross-tenant query is forbidden (403)
    const crossTenantRes = await opGet(
      new NextRequest("http://localhost:3000/api/v3/operations/tenant-a:timeout-sell-1", {
        headers: { "x-tenant-key": tenantBKey },
      }),
      { params: Promise.resolve({ idempotencyKey: "tenant-a:timeout-sell-1" }) }
    );
    expect(crossTenantRes.status).toBe(403);

    // Before receipt mines: status is SUBMITTED, outcome: "unknown"
    const pendingOpRes = await opGet(
      new NextRequest("http://localhost:3000/api/v3/operations/timeout-sell-1", {
        headers: { "x-tenant-key": tenantAKey },
      }),
      { params: Promise.resolve({ idempotencyKey: "timeout-sell-1" }) }
    );
    expect(pendingOpRes.status).toBe(200);
    const pendingOpJson = await pendingOpRes.json();
    expect(pendingOpJson.status).toBe("SUBMITTED");
    expect(pendingOpJson.outcome).toBe("unknown");

    // Once receipt with UnitSold is mined: status resolves to MINED, outcome: "confirmed"
    const encodedLog = v3Interface.encodeEventLog(
      v3Interface.getEvent("UnitSold")!,
      [unitHash1, 1, dispenserWallet.address, BigInt(boxId1)]
    );
    mockState.receipts.set(pendingTxHash, {
      blockNumber: 120,
      status: 1,
      logs: [
        {
          address: TEST_CONTRACT,
          topics: encodedLog.topics,
          data: encodedLog.data,
          transactionHash: pendingTxHash,
          index: 0,
          blockNumber: 120,
          blockHash: ethers.ZeroHash,
        },
      ],
    });

    const minedOpRes = await opGet(
      new NextRequest("http://localhost:3000/api/v3/operations/timeout-sell-1", {
        headers: { "x-tenant-key": tenantAKey },
      }),
      { params: Promise.resolve({ idempotencyKey: "timeout-sell-1" }) }
    );
    expect(minedOpRes.status).toBe(200);
    const minedOpJson = await minedOpRes.json();
    expect(minedOpJson.success).toBe(true);
    expect(minedOpJson.status).toBe("MINED");
    expect(minedOpJson.outcome).toBe("confirmed");
  });

  it("11. Cross-operation race guards return 409 (SELL vs SHIP on boxed unit, ADD_UNITS vs ADD_UNITS)", async () => {
    const { POST: shipPost } = await import("../src/app/api/v3/boxes/[boxId]/ship/route");
    const { POST: addPost } = await import("../src/app/api/v3/boxes/[boxId]/add-units/route");

    // Simulate in-flight SELL targeting unitHash1 (member of boxId1)
    mockState.operations.set("tenant-a:inflight-sell-1", {
      id: 1,
      idempotencyKey: "tenant-a:inflight-sell-1",
      opType: "SELL",
      targetId: unitHash1,
      status: "SUBMITTED",
      payloadHash: "p",
    });

    const shipRes = await shipPost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId1}/ship`, {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "race-ship-1",
        },
        body: JSON.stringify({
          actorAddress: dispenserWallet.address,
          receiverAddress: handlerWallet.address,
        }),
      }),
      { params: Promise.resolve({ boxId: boxId1 }) }
    );
    expect(shipRes.status).toBe(409);
    const shipJson = await shipRes.json();
    expect(shipJson.outcome).toBe("not_executed");
    expect(shipJson.reason).toBe("MEMBER_UNIT_OP_IN_FLIGHT");

    // Concurrent ADD_UNITS for unitHash1 already in boxId1 returns 409
    const addRes = await addPost(
      new NextRequest("http://localhost:3000/api/v3/boxes/9999/add-units", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "race-add-1",
        },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          unitHashes: [unitHash1],
        }),
      }),
      { params: Promise.resolve({ boxId: "9999" }) }
    );
    expect(addRes.status).toBe(409);
    const addJson = await addRes.json();
    expect(addJson.outcome).toBe("not_executed");
    expect(addJson.reason).toBe("UNIT_ALREADY_IN_BOX");
  });

  it("12. Public box resolver hides box_members/unitHashes and returns uniform 404 + Cache-Control: no-store", async () => {
    const { GET: boxGet } = await import("../src/app/api/v3/boxes/[boxId]/route");

    const okRes = await boxGet(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId1}`),
      { params: Promise.resolve({ boxId: boxId1 }) }
    );
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.boxId).toBe(boxId1);
    expect(okJson.status).toBe("RECEIVED");
    expect(okJson.memberCount).toBe(1);
    expect(okJson.batchId).toBe(1);
    expect(okJson.owner).toBe(dispenserWallet.address.toLowerCase());
    expect(okJson.intendedReceiver).toBeNull();
    expect(okJson.recalled).toBe(false);
    expect(okJson.sscc).toBe("006141410000000018");
    // Privacy invariant: NEVER expose box_members or unit hashes
    expect((okJson as any).members).toBeUndefined();
    expect((okJson as any).box_members).toBeUndefined();
    expect((okJson as any).unitHashes).toBeUndefined();
    expect(JSON.stringify(okJson)).not.toContain(unitHash1);

    // Uniform 404 on unknown numeric boxId and malformed id
    const miss1 = await boxGet(
      new NextRequest("http://localhost:3000/api/v3/boxes/99999999999"),
      { params: Promise.resolve({ boxId: "99999999999" }) }
    );
    const miss2 = await boxGet(
      new NextRequest("http://localhost:3000/api/v3/boxes/0xdeadbeef"),
      { params: Promise.resolve({ boxId: "0xdeadbeef" }) }
    );
    const miss3 = await boxGet(
      new NextRequest("http://localhost:3000/api/v3/boxes/not-a-valid-box"),
      { params: Promise.resolve({ boxId: "not-a-valid-box" }) }
    );
    const miss4 = await boxGet(
      new NextRequest("http://localhost:3000/api/v3/boxes/%E0%A4%A"),
      { params: Promise.resolve({ boxId: "%E0%A4%A" }) }
    );

    expect(miss1.status).toBe(404);
    expect(miss2.status).toBe(404);
    expect(miss3.status).toBe(404);
    expect(miss4.status).toBe(404);
    expect(miss1.headers.get("cache-control")).toContain("no-store");
    expect(miss2.headers.get("cache-control")).toContain("no-store");
    expect(miss4.headers.get("cache-control")).toContain("no-store");

    const m1 = await miss1.json();
    const m2 = await miss2.json();
    const m3 = await miss3.json();
    const m4 = await miss4.json();
    expect(m1).toEqual(m2);
    expect(m2).toEqual(m3);
    expect(m3).toEqual(m4);
    expect(m1.error).toBe("BOX_NOT_FOUND");
  });

  it("13. Cross-tenant isolation blocks Tenant B from Tenant A receive session", async () => {
    const sid = crypto.randomUUID();
    mockState.sessions.set(sid, {
      sessionId: sid,
      chainId: TEST_CHAIN_ID,
      contractAddress: TEST_CONTRACT,
      tenantId: "tenant-a",
      boxId: boxId1,
      receiverAddress: dispenserWallet.address.toLowerCase(),
      mode: "VERIFIED",
      sampledTargets: [],
      scannedUnits: [],
      expectedCount: 1,
      status: "OPEN",
      txHash: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const { GET: sessionGet } = await import("../src/app/api/v3/receive/sessions/[sessionId]/route");
    const { POST: sessionScan } = await import("../src/app/api/v3/receive/sessions/[sessionId]/scan/route");

    const rGet = await sessionGet(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${sid}`, {
        headers: { "x-tenant-key": tenantBKey },
      }),
      { params: Promise.resolve({ sessionId: sid }) }
    );
    expect(rGet.status).toBe(403);

    const rScan = await sessionScan(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${sid}/scan`, {
        method: "POST",
        headers: { "x-tenant-key": tenantBKey },
        body: JSON.stringify({ unitHash: unitHash1 }),
      }),
      { params: Promise.resolve({ sessionId: sid }) }
    );
    expect(rScan.status).toBe(403);
    expect((await rScan.json()).outcome).toBe("not_executed");
  });

  it("14. POST /api/v3/units/issue-seal verifies EIP-712 ('PharmaTreeV3','3') manufacturer signature and prevents replay", async () => {
    const { POST: issueSealPost } = await import("../src/app/api/v3/units/issue-seal/route");
    const nonce = ethers.keccak256(ethers.toUtf8Bytes("seal-nonce-1"));
    const deadline = Math.floor(Date.now() / 1000) + 300;
    const domain = {
      name: "PharmaTreeV3",
      version: "3",
      chainId: BigInt(TEST_CHAIN_ID),
      verifyingContract: ethers.getAddress(TEST_CONTRACT),
    };
    const types = {
      IssueSeal: [
        { name: "unitHash", type: "bytes32" },
        { name: "nonce", type: "bytes32" },
        { name: "deadline", type: "uint256" },
      ],
    };

    // Non-manufacturer signature rejected with 403
    const badSig = await handlerWallet.signTypedData(domain, types, {
      unitHash: unitHash2,
      nonce,
      deadline: BigInt(deadline),
    });
    const badRes = await issueSealPost(
      new NextRequest("http://localhost:3000/api/v3/units/issue-seal", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey },
        body: JSON.stringify({
          unitHash: unitHash2.toUpperCase().replace("0X", "0x"),
          nonce,
          deadline,
          signature: badSig,
        }),
      })
    );
    expect(badRes.status).toBe(403);
    expect((await badRes.json()).outcome).toBe("not_executed");

    // Valid manufacturer signature succeeds (201) and returns 12-char Crockford Base32 secret
    const goodSig = await mfrWallet.signTypedData(domain, types, {
      unitHash: unitHash2,
      nonce,
      deadline: BigInt(deadline),
    });
    const okRes = await issueSealPost(
      new NextRequest("http://localhost:3000/api/v3/units/issue-seal", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey },
        body: JSON.stringify({
          unitHash: unitHash2.toUpperCase().replace("0X", "0x"),
          nonce,
          deadline,
          signature: goodSig,
        }),
      })
    );
    expect(okRes.status).toBe(201);
    const okJson = await okRes.json();
    expect(okJson.success).toBe(true);
    expect(okJson.unitHash).toBe(unitHash2);
    expect(okJson.secret).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);

    // Replaying same nonce is rejected (409 REPLAYED_SIGNATURE)
    const replayRes = await issueSealPost(
      new NextRequest("http://localhost:3000/api/v3/units/issue-seal", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey },
        body: JSON.stringify({
          unitHash: unitHash2,
          nonce,
          deadline,
          signature: goodSig,
        }),
      })
    );
    expect(replayRes.status).toBe(409);
    expect((await replayRes.json()).error).toBe("REPLAYED_SIGNATURE");
  });

  it("15. Boxes [boxId]/* routes run actor/role and idempotency guards BEFORE resolveBoxIdentifier (403/400 instead of 404 on unknown SSCC)", async () => {
    const dbMod = await import("../src/lib/v3/db");
    const { POST: addPost } = await import("../src/app/api/v3/boxes/[boxId]/add-units/route");
    const { POST: remPost } = await import("../src/app/api/v3/boxes/[boxId]/remove-units/route");
    const { POST: sealPost } = await import("../src/app/api/v3/boxes/[boxId]/seal/route");
    const { POST: shipPost } = await import("../src/app/api/v3/boxes/[boxId]/ship/route");
    const { POST: cancelPost } = await import("../src/app/api/v3/boxes/[boxId]/cancel-shipment/route");

    const unknownSscc = "006141419999999993";

    const calls = [
      addPost(
        new NextRequest(`http://localhost:3000/api/v3/boxes/${unknownSscc}/add-units`, {
          method: "POST",
          headers: { "x-tenant-key": tenantBKey, "idempotency-key": "sec-ord-1" },
          body: JSON.stringify({ actorAddress: mfrWallet.address, unitHashes: [unitHash2] }),
        }),
        { params: Promise.resolve({ boxId: unknownSscc }) }
      ),
      remPost(
        new NextRequest(`http://localhost:3000/api/v3/boxes/${unknownSscc}/remove-units`, {
          method: "POST",
          headers: { "x-tenant-key": tenantBKey, "idempotency-key": "sec-ord-2" },
          body: JSON.stringify({ actorAddress: mfrWallet.address, unitHashes: [unitHash2] }),
        }),
        { params: Promise.resolve({ boxId: unknownSscc }) }
      ),
      sealPost(
        new NextRequest(`http://localhost:3000/api/v3/boxes/${unknownSscc}/seal`, {
          method: "POST",
          headers: { "x-tenant-key": tenantBKey, "idempotency-key": "sec-ord-3" },
          body: JSON.stringify({ actorAddress: mfrWallet.address }),
        }),
        { params: Promise.resolve({ boxId: unknownSscc }) }
      ),
      shipPost(
        new NextRequest(`http://localhost:3000/api/v3/boxes/${unknownSscc}/ship`, {
          method: "POST",
          headers: { "x-tenant-key": tenantBKey, "idempotency-key": "sec-ord-4" },
          body: JSON.stringify({
            actorAddress: mfrWallet.address,
            receiverAddress: handlerWallet.address,
          }),
        }),
        { params: Promise.resolve({ boxId: unknownSscc }) }
      ),
      cancelPost(
        new NextRequest(`http://localhost:3000/api/v3/boxes/${unknownSscc}/cancel-shipment`, {
          method: "POST",
          headers: { "x-tenant-key": tenantBKey, "idempotency-key": "sec-ord-5" },
          body: JSON.stringify({ actorAddress: mfrWallet.address }),
        }),
        { params: Promise.resolve({ boxId: unknownSscc }) }
      ),
    ];

    const responses = await Promise.all(calls);
    for (const r of responses) {
      expect(r.status).toBe(403);
      const j = await r.json();
      expect(j.error).toBe("UNAUTHORIZED_TENANT_VENDOR");
      expect(j.outcome).toBe("not_executed");
    }
    expect(dbMod.getV3BoxBySscc).not.toHaveBeenCalled();

    // Missing Idempotency-Key with authorized actor also returns 400 before resolveBoxIdentifier
    const noKeySeal = await sealPost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${unknownSscc}/seal`, {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey },
        body: JSON.stringify({ actorAddress: mfrWallet.address }),
      }),
      { params: Promise.resolve({ boxId: unknownSscc }) }
    );
    expect(noKeySeal.status).toBe(400);
    expect((await noKeySeal.json()).error).toBe("MISSING_IDEMPOTENCY_KEY");
    expect(dbMod.getV3BoxBySscc).not.toHaveBeenCalled();
  });

  it("16. Receive session finish replays MINED response in SUBMITTING state after operations/[key] resolution and enforces atomic OPEN -> SUBMITTING", async () => {
    const { POST: finishPost } = await import("../src/app/api/v3/receive/sessions/[sessionId]/finish/route");
    const { GET: opGet } = await import("../src/app/api/v3/operations/[idempotencyKey]/route");

    const rcvBoxId = "4444555566667777";
    mockState.boxes.set(rcvBoxId, {
      owner: mfrWallet.address.toLowerCase(),
      intendedReceiver: handlerWallet.address.toLowerCase(),
      batchId: 1,
      memberCount: 1,
      status: BoxStatus.Shipped,
      preShipStatus: BoxStatus.Sealed,
      receiveNonce: BigInt(0),
      parentBoxId: "0",
    });
    mockState.boxMembers.set(rcvBoxId, new Set([unitHash2]));

    const sid = crypto.randomUUID();
    mockState.sessions.set(sid, {
      sessionId: sid,
      chainId: TEST_CHAIN_ID,
      contractAddress: TEST_CONTRACT,
      tenantId: "tenant-a",
      boxId: rcvBoxId,
      receiverAddress: handlerWallet.address.toLowerCase(),
      mode: "VERIFIED",
      sampledTargets: [],
      scannedUnits: [unitHash2],
      expectedCount: 1,
      status: "OPEN",
      txHash: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const pendingTxHash = ethers.keccak256(ethers.toUtf8Bytes("pending-rcv-tx")).toLowerCase();
    mockState.submitImpl = async (opts: any) => {
      await opts.onSubmitted(pendingTxHash, 9);
      throw new Error("RPC wait timeout exceeded");
    };

    const deadline = Math.floor(Date.now() / 1000) + 600;
    // 1. First finish times out post-broadcast -> 504 outcome: "unknown", session now SUBMITTING
    const firstRes = await finishPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${sid}/finish`, {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey, "idempotency-key": "rcv-timeout-1" },
        body: JSON.stringify({ signature: "0x1234", deadline }),
      }),
      { params: Promise.resolve({ sessionId: sid }) }
    );
    expect(firstRes.status).toBe(504);
    expect(mockState.sessions.get(sid).status).toBe("SUBMITTING");

    // 2. Retry while still SUBMITTED returns 409 TRANSACTION_IN_PROGRESS (not SESSION_NOT_OPEN)
    const inFlightRetry = await finishPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${sid}/finish`, {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey, "idempotency-key": "rcv-timeout-1" },
        body: JSON.stringify({ signature: "0x1234", deadline }),
      }),
      { params: Promise.resolve({ sessionId: sid }) }
    );
    expect(inFlightRetry.status).toBe(409);
    expect((await inFlightRetry.json()).error).toBe("TRANSACTION_IN_PROGRESS");

    // 3. Even if op becomes MINED while session is still SUBMITTING, finish replays 200 (X-Idempotency-Replay: true)
    const encodedRcvLog = v3Interface.encodeEventLog(v3Interface.getEvent("BoxReceived")!, [
      BigInt(rcvBoxId),
      mfrWallet.address,
      handlerWallet.address,
      1,
      BigInt(0),
    ]);
    mockState.receipts.set(pendingTxHash, {
      blockNumber: 130,
      status: 1,
      logs: [
        {
          address: TEST_CONTRACT,
          topics: encodedRcvLog.topics,
          data: encodedRcvLog.data,
          transactionHash: pendingTxHash,
          index: 0,
          blockNumber: 130,
          blockHash: ethers.ZeroHash,
        },
      ],
    });

    // Simulate op MINED before session status updated (edge case)
    mockState.operations.get("tenant-a:rcv-timeout-1").status = "MINED";
    mockState.operations.get("tenant-a:rcv-timeout-1").responsePayload = {
      success: true,
      txHash: pendingTxHash,
      opType: "RECEIVE",
      targetId: rcvBoxId,
    };
    const replayWhileSubmitting = await finishPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${sid}/finish`, {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey, "idempotency-key": "rcv-timeout-1" },
        body: JSON.stringify({ signature: "0x1234", deadline }),
      }),
      { params: Promise.resolve({ sessionId: sid }) }
    );
    expect(replayWhileSubmitting.status).toBe(200);
    expect(replayWhileSubmitting.headers.get("x-idempotency-replay")).toBe("true");

    // 4. Reset op to SUBMITTED and resolve via GET /api/v3/operations/[key] -> transitions session SUBMITTING -> COMPLETED
    mockState.operations.get("tenant-a:rcv-timeout-1").status = "SUBMITTED";
    mockState.operations.get("tenant-a:rcv-timeout-1").responsePayload = null;
    const opRes = await opGet(
      new NextRequest("http://localhost:3000/api/v3/operations/rcv-timeout-1", {
        headers: { "x-tenant-key": tenantAKey },
      }),
      { params: Promise.resolve({ idempotencyKey: "rcv-timeout-1" }) }
    );
    expect(opRes.status).toBe(200);
    expect((await opRes.json()).status).toBe("MINED");
    expect(mockState.sessions.get(sid).status).toBe("COMPLETED");

    // 5. Atomic OPEN -> SUBMITTING check blocks if session flipped concurrently before updateReceiveSessionStatus
    const sid2 = crypto.randomUUID();
    mockState.sessions.set(sid2, {
      sessionId: sid2,
      chainId: TEST_CHAIN_ID,
      contractAddress: TEST_CONTRACT,
      tenantId: "tenant-a",
      boxId: rcvBoxId,
      receiverAddress: handlerWallet.address.toLowerCase(),
      mode: "VERIFIED",
      sampledTargets: [],
      scannedUnits: [unitHash2],
      expectedCount: 1,
      status: "OPEN",
      txHash: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const dbMod = await import("../src/lib/v3/db");
    vi.mocked(dbMod.updateReceiveSessionStatus).mockResolvedValueOnce(null);
    mockState.submitImpl = vi.fn();
    const raceRes = await finishPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${sid2}/finish`, {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey, "idempotency-key": "rcv-race-2" },
        body: JSON.stringify({ signature: "0x1234", deadline }),
      }),
      { params: Promise.resolve({ sessionId: sid2 }) }
    );
    expect(raceRes.status).toBe(409);
    const raceJson = await raceRes.json();
    expect(raceJson.error).toBe("SESSION_NOT_OPEN");
    expect(raceJson.outcome).toBe("not_executed");
    expect(mockState.operations.has("tenant-a:rcv-race-2")).toBe(false);
    expect(mockState.submitImpl).not.toHaveBeenCalled();
  });

  it("17. register-units (issueSeals: true) fails closed (503 STORE_UNAVAILABLE) if Postgres upsertSealRecord fails and does not mark MINED", async () => {
    const { POST: regUnitsPost } = await import(
      "../src/app/api/v3/manufacturer/batches/[batchId]/register-units/route"
    );

    // Simulate configured Postgres pool failing on seal_secrets write
    setMockNeonPool({
      query: vi.fn(async () => {
        throw new Error("ECONNREFUSED seal_secrets");
      }),
    });

    const newUnit = ethers.keccak256(ethers.toUtf8Bytes("PT1:fail-closed-seal")).toLowerCase();
    const calldata = v3Interface.encodeFunctionData("registerUnits", [BigInt(1), [newUnit]]);
    const regTxHash = ethers.keccak256(ethers.toUtf8Bytes("reg-units-fail-closed")).toLowerCase();
    const encodedRegLog = v3Interface.encodeEventLog(v3Interface.getEvent("UnitsRegistered")!, [
      1,
      mfrWallet.address,
      [newUnit],
    ]);

    mockState.submitImpl = async (opts: any) => {
      await opts.onSubmitted(regTxHash, 3);
      return {
        txHash: regTxHash,
        blockNumber: 77,
        nonce: 3,
        lowBalanceWarning: false,
        receipt: {
          blockNumber: 77,
          status: 1,
          logs: [
            {
              address: TEST_CONTRACT,
              topics: encodedRegLog.topics,
              data: encodedRegLog.data,
              transactionHash: regTxHash,
              index: 0,
              blockNumber: 77,
              blockHash: ethers.ZeroHash,
            },
          ],
        },
      };
    };

    const res = await regUnitsPost(
      new NextRequest("http://localhost:3000/api/v3/manufacturer/batches/1/register-units", {
        method: "POST",
        headers: {
          "x-tenant-key": tenantAKey,
          "idempotency-key": "reg-seal-fail-1",
        },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          unitHashes: [newUnit],
          issueSeals: true,
          forwardRequest: {
            from: mfrWallet.address,
            to: TEST_CONTRACT,
            value: 0,
            gas: 300000,
            nonce: 0,
            deadline: Math.floor(Date.now() / 1000) + 600,
            data: calldata,
            signature: "0x1234",
          },
        }),
      }),
      { params: Promise.resolve({ batchId: "1" }) }
    );

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toBe("STORE_UNAVAILABLE");
    expect(json.seals).toBeUndefined();
    expect(mockState.operations.get("tenant-a:reg-seal-fail-1")?.status).toBe("SUBMITTED");
  });

  it("18. POST /api/v3/boxes passes ownerAddress and blockNumber to setV3BoxSscc and surfaces STORE_UNAVAILABLE on Postgres failure", async () => {
    const { POST: createBoxPost } = await import("../src/app/api/v3/boxes/route");
    const dbMod = await import("../src/lib/v3/db");

    const newBoxId = "998877665544";
    const calldata = v3Interface.encodeFunctionData("createBox", [BigInt(newBoxId)]);
    const boxTxHash = ethers.keccak256(ethers.toUtf8Bytes("create-box-sscc-fail")).toLowerCase();
    const encodedBoxLog = v3Interface.encodeEventLog(v3Interface.getEvent("BoxCreated")!, [
      BigInt(newBoxId),
      mfrWallet.address,
      BigInt(0),
    ]);

    mockState.submitImpl = async (opts: any) => {
      await opts.onSubmitted(boxTxHash, 4);
      return {
        txHash: boxTxHash,
        blockNumber: 88,
        nonce: 4,
        lowBalanceWarning: false,
        receipt: {
          blockNumber: 88,
          status: 1,
          logs: [
            {
              address: TEST_CONTRACT,
              topics: encodedBoxLog.topics,
              data: encodedBoxLog.data,
              transactionHash: boxTxHash,
              index: 0,
              blockNumber: 88,
              blockHash: ethers.ZeroHash,
            },
          ],
        },
      };
    };

    const fwd = {
      from: mfrWallet.address,
      to: TEST_CONTRACT,
      value: 0,
      gas: 300000,
      nonce: 0,
      deadline: Math.floor(Date.now() / 1000) + 600,
      data: calldata,
      signature: "0x1234",
    };

    // Success path passes ownerAddress and blockNumber
    const okRes = await createBoxPost(
      new NextRequest("http://localhost:3000/api/v3/boxes", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey, "idempotency-key": "box-sscc-ok-1" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          boxId: newBoxId,
          forwardRequest: fwd,
        }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(dbMod.setV3BoxSscc).toHaveBeenCalledWith(
      TEST_CHAIN_ID,
      TEST_CONTRACT,
      newBoxId,
      expect.stringMatching(/^\d{18}$/),
      expect.anything(),
      { ownerAddress: mfrWallet.address.toLowerCase(), blockNumber: 88 }
    );

    // Postgres failure during setV3BoxSscc is NOT silently swallowed
    vi.mocked(dbMod.setV3BoxSscc).mockRejectedValueOnce(
      new dbMod.DurableStoreUnavailable("Simulated SSCC persist failure")
    );
    const failRes = await createBoxPost(
      new NextRequest("http://localhost:3000/api/v3/boxes", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey, "idempotency-key": "box-sscc-fail-2" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          boxId: "998877665545",
          forwardRequest: {
            ...fwd,
            data: v3Interface.encodeFunctionData("createBox", [BigInt("998877665545")]),
          },
        }),
      })
    );
    expect(failRes.status).toBe(503);
    expect((await failRes.json()).error).toBe("STORE_UNAVAILABLE");
  });

  it("19. POST /api/v3/units/issue-seal fails closed (503 STORE_UNAVAILABLE) when Postgres upsertSealRecord fails", async () => {
    const { POST: issueSealPost } = await import("../src/app/api/v3/units/issue-seal/route");

    // Simulate Postgres outage on seal_secrets write (even in non-production test env)
    setMockNeonPool({
      query: vi.fn(async () => {
        throw new Error("ECONNREFUSED seal_secrets");
      }),
    });

    const nonce = ethers.keccak256(ethers.toUtf8Bytes("seal-fail-closed-nonce"));
    const deadline = Math.floor(Date.now() / 1000) + 300;
    const domain = {
      name: "PharmaTreeV3",
      version: "3",
      chainId: BigInt(TEST_CHAIN_ID),
      verifyingContract: ethers.getAddress(TEST_CONTRACT),
    };
    const types = {
      IssueSeal: [
        { name: "unitHash", type: "bytes32" },
        { name: "nonce", type: "bytes32" },
        { name: "deadline", type: "uint256" },
      ],
    };

    const sig = await mfrWallet.signTypedData(domain, types, {
      unitHash: unitHash2,
      nonce,
      deadline: BigInt(deadline),
    });

    const res = await issueSealPost(
      new NextRequest("http://localhost:3000/api/v3/units/issue-seal", {
        method: "POST",
        headers: { "x-tenant-key": tenantAKey },
        body: JSON.stringify({
          unitHash: unitHash2,
          nonce,
          deadline,
          signature: sig,
        }),
      })
    );

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toBe("STORE_UNAVAILABLE");
    expect(json.outcome).toBe("not_executed");
    expect(json.secret).toBeUndefined();
  });
});
