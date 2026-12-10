import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import crypto from "crypto";
import {
  registerTenantInMemory,
  hashApiKey,
  resetTenantQuotaMemory,
} from "../src/lib/tenantAuth";
import { resetRateLimitStore, simulateRedisError } from "../src/lib/rateLimit";
import { resetInMemorySeals, resetInMemorySealAttempts, resetInMemoryIncidents } from "../src/lib/db";
import { computeSerialHash } from "../src/lib/serial";
import { generateSscc18 } from "../src/lib/gs1";
import {
  BatchStatus,
  BoxStatus,
  DISPENSER_ROLE,
  HANDLER_ROLE,
  MANUFACTURER_ROLE,
  QA_ROLE,
  UnitStatus,
  v3Interface,
  FORWARD_REQUEST_EIP712_TYPES,
} from "../src/lib/v3/pharmaTreeV3";
import { encryptSignerPrivateKey } from "../src/lib/v3/signerVault";

const {
  mfrWallet,
  handlerWallet,
  pharmacyWallet,
  qaWallet,
  relayerWallet,
  TEST_CONTRACT,
  TEST_FORWARDER,
  TEST_CHAIN_ID,
  TEST_ENC_KEY,
  state,
  mockProvider,
} = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ethers: E } = require("ethers");
  const contractAddr = "0x1111111111111111111111111111111111111111";
  const st = {
    roles: new Map<string, Set<string>>(),
    batches: new Map<number, any>(),
    boxes: new Map<string, any>(),
    units: new Map<string, any>(),
    boxMembers: new Map<string, Set<string>>(),
    events: [] as any[],
    operations: new Map<string, any>(),
    sessions: new Map<string, any>(),
    policies: new Map<string, string[]>(),
    signers: new Map<string, any>(),
    signerAudit: [] as any[],
    incidents: [] as any[],
    batchCounter: 0,
    forwarderNonces: new Map<string, bigint>(),
  };
  return {
    mfrWallet: E.Wallet.createRandom(),
    handlerWallet: E.Wallet.createRandom(),
    pharmacyWallet: E.Wallet.createRandom(),
    qaWallet: E.Wallet.createRandom(),
    relayerWallet: E.Wallet.createRandom(),
    TEST_CONTRACT: contractAddr,
    TEST_FORWARDER: "0x2222222222222222222222222222222222222222",
    TEST_CHAIN_ID: 31337,
    TEST_ENC_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    state: st,
    mockProvider: {
      getTransactionReceipt: async () => null,
      getBalance: async () => E.parseEther("1.0"),
      getBlockNumber: async () => 200,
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
    dispenser: pharmacyWallet.address,
    qa: qaWallet.address,
  }),
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    saveIncidentReport: vi.fn(async (report: any) => {
      state.incidents.push(report);
    }),
  };
});

// buildFakeLog is hoisted above

vi.mock("@/lib/v3/pharmaTreeV3", async (importOriginal) => {
  const actual: any = await importOriginal();
  const buildFakeLog = (eventName: string, args: any[], txHash: string, blockNumber = 50) => {
    const frag = actual.v3Interface.getEvent(eventName)!;
    const encoded = actual.v3Interface.encodeEventLog(frag, args);
    return {
      address: TEST_CONTRACT,
      topics: encoded.topics,
      data: encoded.data,
      transactionHash: txHash,
      index: 0,
      blockNumber,
      blockHash: ethers.ZeroHash,
    };
  };
  return {
    ...actual,
    hasV3Role: vi.fn(async (role: string, account: string) => {
      return Boolean(state.roles.get(account.toLowerCase())?.has(role));
    }),
    fetchBatchInfo: vi.fn(async (batchId: number) => {
      const b = state.batches.get(Number(batchId));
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
      const b = state.boxes.get(String(boxId));
      if (!b) {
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
      return b;
    }),
    fetchUnitInfo: vi.fn(async (unitHash: string) => {
      const u = state.units.get(unitHash.toLowerCase());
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
      const batch = state.batches.get(u.batchId);
      const box = u.boxId && u.boxId !== "0" ? state.boxes.get(u.boxId) : null;
      return {
        batchId: u.batchId,
        owner: box ? box.owner : u.owner,
        boxId: u.boxId || "0",
        status: u.status,
        batchRecalled: Boolean(batch?.recalled),
        expiry: batch?.expiry ?? u.expiry ?? 0,
      };
    }),
    getRelayerWallet: vi.fn(() => relayerWallet),
    getV3ForwarderContract: vi.fn(() => ({
      nonces: vi.fn(async (addr: string) => state.forwarderNonces.get(addr.toLowerCase()) ?? BigInt(0)),
      verify: vi.fn(async () => true),
    })),
    submitV3Transaction: vi.fn(async (opts: any) => {
      const txHash = ethers.keccak256(ethers.toUtf8Bytes(`flow:${Date.now()}:${Math.random()}`));
      const blockNumber = 50 + state.events.length;
      if (opts.onSubmitted) {
        await opts.onSubmitted(txHash, 1);
      }

      let method = opts.method;
      let args = opts.args;
      let caller = relayerWallet.address.toLowerCase();

      if (opts.forwardRequest) {
        caller = opts.forwardRequest.from.toLowerCase();
        const decoded = v3Interface.parseTransaction({ data: opts.forwardRequest.data });
        method = decoded!.name;
        args = Array.from(decoded!.args);
        const curNonce = state.forwarderNonces.get(caller) ?? BigInt(0);
        state.forwarderNonces.set(caller, curNonce + BigInt(1));
      }

      const logs: any[] = [];
      if (method === "createBatch") {
        const batchId = ++state.batchCounter;
        const [gtinHash, lotHash, expiry, declaredCount] = args;
        state.batches.set(batchId, {
          gtinHash,
          lotHash,
          manufacturer: caller,
          expiry: Number(expiry),
          status: BatchStatus.Open,
          recalled: false,
          declaredCount: Number(declaredCount),
          registeredCount: 0,
          activeCount: 0,
          soldCount: 0,
          quarantinedCount: 0,
          recallClearPending: false,
          recallClearAfter: 0,
        });
        logs.push(buildFakeLog("BatchCreated", [batchId, caller, gtinHash, lotHash, expiry, declaredCount], txHash, blockNumber));
      } else if (method === "registerUnits") {
        const batchId = Number(args[0]);
        const unitHashes = args[1] as string[];
        const batch = state.batches.get(batchId);
        for (const uh of unitHashes) {
          state.units.set(uh.toLowerCase(), {
            batchId,
            owner: caller,
            boxId: "0",
            status: UnitStatus.Active,
            expiry: batch.expiry,
          });
        }
        batch.registeredCount += unitHashes.length;
        batch.activeCount += unitHashes.length;
        logs.push(buildFakeLog("UnitsRegistered", [batchId, caller, unitHashes], txHash, blockNumber));
      } else if (method === "closeBatch") {
        const batchId = Number(args[0]);
        state.batches.get(batchId).status = BatchStatus.Closed;
        logs.push(buildFakeLog("BatchClosed", [batchId, caller], txHash, blockNumber));
      } else if (method === "reopenBatch") {
        const [batchId, reasonHash] = args;
        state.batches.get(Number(batchId)).status = BatchStatus.Open;
        logs.push(buildFakeLog("BatchReopened", [Number(batchId), caller, reasonHash], txHash, blockNumber));
      } else if (method === "createBox") {
        const boxId = String(args[0]);
        state.boxes.set(boxId, {
          owner: caller,
          intendedReceiver: ethers.ZeroAddress.toLowerCase(),
          batchId: 0,
          memberCount: 0,
          status: BoxStatus.Open,
          preShipStatus: BoxStatus.None,
          receiveNonce: BigInt(0),
          parentBoxId: "0",
          sscc: null,
        });
        logs.push(buildFakeLog("BoxCreated", [BigInt(boxId), caller, 0], txHash, blockNumber));
      } else if (method === "addUnits") {
        const boxId = String(args[0]);
        const unitHashes = (args[1] as string[]).map((h) => h.toLowerCase());
        const box = state.boxes.get(boxId);
        const set = state.boxMembers.get(boxId) || new Set<string>();
        for (const uh of unitHashes) {
          const u = state.units.get(uh);
          if (box.batchId === 0) box.batchId = u.batchId;
          u.boxId = boxId;
          set.add(uh);
        }
        state.boxMembers.set(boxId, set);
        box.memberCount += unitHashes.length;
        logs.push(buildFakeLog("UnitsAdded", [BigInt(boxId), caller, unitHashes], txHash, blockNumber));
      } else if (method === "removeUnits") {
        const boxId = String(args[0]);
        const unitHashes = (args[1] as string[]).map((h) => h.toLowerCase());
        const box = state.boxes.get(boxId);
        const set = state.boxMembers.get(boxId) || new Set<string>();
        for (const uh of unitHashes) {
          const u = state.units.get(uh);
          u.boxId = "0";
          u.owner = caller;
          set.delete(uh);
        }
        box.memberCount -= unitHashes.length;
        logs.push(buildFakeLog("UnitsRemoved", [BigInt(boxId), caller, unitHashes], txHash, blockNumber));
        if (box.memberCount === 0) {
          box.status = BoxStatus.Closed;
          logs.push(buildFakeLog("BoxClosed", [BigInt(boxId)], txHash, blockNumber));
        }
      } else if (method === "sealBox") {
        const boxId = String(args[0]);
        state.boxes.get(boxId).status = BoxStatus.Sealed;
        logs.push(buildFakeLog("BoxSealed", [BigInt(boxId), caller], txHash, blockNumber));
      } else if (method === "shipBox") {
        const boxId = String(args[0]);
        const receiver = String(args[1]).toLowerCase();
        const box = state.boxes.get(boxId);
        box.preShipStatus = box.status;
        box.status = BoxStatus.Shipped;
        box.intendedReceiver = receiver;
        logs.push(buildFakeLog("BoxShipped", [BigInt(boxId), caller, receiver, box.preShipStatus], txHash, blockNumber));
      } else if (method === "cancelShipment") {
        const boxId = String(args[0]);
        const box = state.boxes.get(boxId);
        box.status = box.preShipStatus;
        box.intendedReceiver = ethers.ZeroAddress.toLowerCase();
        logs.push(buildFakeLog("ShipmentCancelled", [BigInt(boxId), caller, box.status], txHash, blockNumber));
      } else if (method === "receiveBox") {
        const boxId = String(args[0]);
        const exUnits = (args[1] as string[]).map((h) => h.toLowerCase());
        const reason = String(args[2]);
        const box = state.boxes.get(boxId);
        const preOwner = box.owner;
        const receiver = box.intendedReceiver;
        const nonce = box.receiveNonce;
        box.receiveNonce = nonce + BigInt(1);
        const set = state.boxMembers.get(boxId) || new Set<string>();
        for (const ex of exUnits) {
          const u = state.units.get(ex);
          u.boxId = "0";
          u.owner = preOwner;
          u.status = UnitStatus.Quarantined;
          set.delete(ex);
          box.memberCount -= 1;
          const b = state.batches.get(u.batchId);
          b.activeCount -= 1;
          b.quarantinedCount += 1;
        }
        if (exUnits.length > 0) {
          logs.push(buildFakeLog("ExceptionsReported", [BigInt(boxId), preOwner, receiver, exUnits, reason], txHash, blockNumber));
        }
        box.owner = receiver;
        box.intendedReceiver = ethers.ZeroAddress.toLowerCase();
        box.status = box.memberCount === 0 ? BoxStatus.Closed : BoxStatus.Received;
        logs.push(buildFakeLog("BoxReceived", [BigInt(boxId), preOwner, receiver, box.memberCount, nonce], txHash, blockNumber));
        if (box.memberCount === 0) {
          logs.push(buildFakeLog("BoxClosed", [BigInt(boxId)], txHash, blockNumber));
        }
      } else if (method === "sellUnit") {
        const unitHash = String(args[0]).toLowerCase();
        const u = state.units.get(unitHash);
        const fromBoxId = u.boxId || "0";
        if (fromBoxId !== "0") {
          const box = state.boxes.get(fromBoxId);
          box.memberCount -= 1;
          state.boxMembers.get(fromBoxId)?.delete(unitHash);
          if (box.memberCount === 0) {
            box.status = BoxStatus.Closed;
            logs.push(buildFakeLog("BoxClosed", [BigInt(fromBoxId)], txHash, blockNumber));
          }
        }
        u.boxId = "0";
        u.owner = caller;
        u.status = UnitStatus.Sold;
        const b = state.batches.get(u.batchId);
        b.activeCount -= 1;
        b.soldCount += 1;
        logs.push(buildFakeLog("UnitSold", [unitHash, u.batchId, caller, BigInt(fromBoxId)], txHash, blockNumber));
      } else if (method === "quarantine") {
        const unitHashes = (args[0] as string[]).map((h) => h.toLowerCase());
        const reasonHash = args[1];
        for (const uh of unitHashes) {
          const u = state.units.get(uh);
          const fromBoxId = u.boxId || "0";
          u.status = UnitStatus.Quarantined;
          const b = state.batches.get(u.batchId);
          b.activeCount -= 1;
          b.quarantinedCount += 1;
          logs.push(buildFakeLog("UnitQuarantined", [uh, u.batchId, caller, reasonHash, BigInt(fromBoxId)], txHash, blockNumber));
        }
      } else if (method === "releaseQuarantine") {
        const unitHashes = (args[0] as string[]).map((h) => h.toLowerCase());
        const evidenceHash = args[1];
        for (const uh of unitHashes) {
          const u = state.units.get(uh);
          u.status = UnitStatus.Active;
          const b = state.batches.get(u.batchId);
          b.quarantinedCount -= 1;
          b.activeCount += 1;
          logs.push(buildFakeLog("UnitReleased", [uh, u.batchId, caller, evidenceHash], txHash, blockNumber));
        }
      } else if (method === "recallBatch") {
        const batchId = Number(args[0]);
        state.batches.get(batchId).recalled = true;
        logs.push(buildFakeLog("BatchRecalled", [batchId, caller, args[1]], txHash, blockNumber));
      } else if (method === "proposeClearRecall") {
        const batchId = Number(args[0]);
        const executeAfter = Math.floor(Date.now() / 1000) + 86400;
        const b = state.batches.get(batchId);
        b.recallClearPending = true;
        b.recallClearAfter = executeAfter;
        logs.push(buildFakeLog("RecallClearProposed", [batchId, caller, args[1], executeAfter], txHash, blockNumber));
      } else if (method === "cancelClearRecall") {
        const batchId = Number(args[0]);
        const b = state.batches.get(batchId);
        b.recallClearPending = false;
        b.recallClearAfter = 0;
        logs.push(buildFakeLog("RecallClearCancelled", [batchId, caller], txHash, blockNumber));
      }

      for (const l of logs) {
        state.events.push({ ...l, eventName: v3Interface.parseLog(l)!.name });
      }
      return {
        txHash,
        blockNumber,
        nonce: 1,
        lowBalanceWarning: false,
        receipt: { blockNumber, status: 1, logs },
      };
    }),
  };
});

vi.mock("@/lib/v3/signerVault", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    signReceiveBoxWithVault: vi.fn(async (opts: any) => {
      const rec = state.signers.get(`${opts.tenantId}:${opts.signerAddress.toLowerCase()}`);
      if (!rec) throw new actual.SignerVaultError("SIGNER_NOT_FOUND", "Not found");
      if (rec.status !== "ACTIVE") throw new actual.SignerVaultError("SIGNER_REVOKED", "Revoked");
      const priv = actual.decryptSignerPrivateKey(
        rec.envelope,
        opts.tenantId,
        opts.signerAddress,
        TEST_ENC_KEY
      );
      const w = new ethers.Wallet(priv);
      const exHash =
        opts.exceptionUnits.length === 0
          ? ethers.keccak256("0x")
          : ethers.solidityPackedKeccak256(
              opts.exceptionUnits.map(() => "bytes32"),
              opts.exceptionUnits
            );
      const signature = await w.signTypedData(
        {
          name: "PharmaTreeV3",
          version: "3",
          chainId: BigInt(opts.chainId),
          verifyingContract: ethers.getAddress(opts.contractAddress),
        },
        actual.RECEIVE_BOX_EIP712_TYPES,
        {
          boxId: BigInt(opts.boxId),
          exceptionUnitsHash: exHash,
          reasonHash: ethers.keccak256(ethers.toUtf8Bytes(opts.reason)),
          nonce: BigInt(opts.nonce),
          deadline: BigInt(opts.deadline),
        }
      );
      state.signerAudit.push({ opType: "RECEIVE_BOX", outcome: "SIGNED" });
      return { signature, signerAddress: w.address.toLowerCase() };
    }),
    signForwardRequestWithVault: vi.fn(async (opts: any) => {
      const rec = state.signers.get(`${opts.tenantId}:${opts.signerAddress.toLowerCase()}`);
      if (!rec) throw new actual.SignerVaultError("SIGNER_NOT_FOUND", "Not found");
      const priv = actual.decryptSignerPrivateKey(
        rec.envelope,
        opts.tenantId,
        opts.signerAddress,
        TEST_ENC_KEY
      );
      const w = new ethers.Wallet(priv);
      const signature = await w.signTypedData(
        {
          name: "PharmaTreeForwarder",
          version: "1",
          chainId: BigInt(opts.chainId),
          verifyingContract: ethers.getAddress(opts.forwarderAddress),
        },
        actual.FORWARD_REQUEST_EIP712_TYPES,
        {
          from: ethers.getAddress(opts.request.from),
          to: ethers.getAddress(opts.request.to),
          value: BigInt(opts.request.value),
          gas: BigInt(opts.request.gas),
          nonce: BigInt(opts.request.nonce),
          deadline: Number(opts.request.deadline),
          data: opts.request.data,
        }
      );
      state.signerAudit.push({ opType: opts.opType, outcome: "SIGNED" });
      return { signature, signerAddress: w.address.toLowerCase() };
    }),
  };
});

vi.mock("@/lib/v3/db", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getV3Pool: () => ({}),
    reconcileExpiredOperations: vi.fn(async () => ({ reconciledCount: 0, freedCount: 0 })),
    createOperationOrReplay: vi.fn(async (opts: any) => {
      const existing = state.operations.get(opts.idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== opts.payloadHash) {
          return { outcome: "IDEMPOTENCY_MISMATCH", message: "Mismatch" };
        }
        if (existing.status === "MINED") return { outcome: "REPLAY", existingRecord: existing };
      }
      const rec = {
        id: state.operations.size + 1,
        ...opts,
        status: "PENDING",
        txHash: null,
        responsePayload: null,
      };
      state.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveBoxAddUnits: vi.fn(async (opts: any) => {
      const rec = { id: state.operations.size + 1, ...opts, opType: "ADD_UNITS", targetId: opts.boxId, status: "PENDING" };
      state.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveRemoveUnits: vi.fn(async (opts: any) => {
      const rec = { id: state.operations.size + 1, ...opts, opType: "REMOVE_UNITS", targetId: opts.boxId, status: "PENDING" };
      state.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveSealBox: vi.fn(async (opts: any) => {
      const rec = { id: state.operations.size + 1, ...opts, opType: "SEAL", targetId: opts.boxId, status: "PENDING" };
      state.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveShipBox: vi.fn(async (opts: any) => {
      const rec = { id: state.operations.size + 1, ...opts, opType: "SHIP", targetId: opts.boxId, status: "PENDING" };
      state.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveCancelShipment: vi.fn(async (opts: any) => {
      const rec = { id: state.operations.size + 1, ...opts, opType: "CANCEL_SHIPMENT", targetId: opts.boxId, status: "PENDING" };
      state.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveReceiveBox: vi.fn(async (opts: any) => {
      const rec = { id: state.operations.size + 1, ...opts, opType: "RECEIVE", targetId: opts.boxId, status: "PENDING" };
      state.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    reserveSellUnit: vi.fn(async (opts: any) => {
      const existing = state.operations.get(opts.idempotencyKey);
      if (existing && existing.status === "MINED") {
        if (existing.payloadHash !== opts.payloadHash) {
          return { outcome: "IDEMPOTENCY_MISMATCH", message: "Mismatch" };
        }
        return { outcome: "REPLAY", existingRecord: existing };
      }
      const rec = { id: state.operations.size + 1, ...opts, opType: "SELL", targetId: opts.unitHash, status: "PENDING" };
      state.operations.set(opts.idempotencyKey, rec);
      return { outcome: "ACQUIRED", operation: rec };
    }),
    rollbackBoxAddUnits: vi.fn(async () => {}),
    markOperationSubmitted: vi.fn(async (key: string, txHash: string) => {
      const op = state.operations.get(key);
      if (op) {
        op.status = "SUBMITTED";
        op.txHash = txHash;
      }
      return op || null;
    }),
    markOperationMined: vi.fn(async (key: string, txHash: string, payload: any) => {
      const op = state.operations.get(key);
      if (op) {
        op.status = "MINED";
        op.txHash = txHash;
        op.responsePayload = payload;
      }
      return op || null;
    }),
    markOperationFailed: vi.fn(async (key: string, msg: string) => {
      const op = state.operations.get(key);
      if (op) {
        op.status = "FAILED";
        op.errorMessage = msg;
      }
      return op || null;
    }),
    releasePendingOperation: vi.fn(async (key: string) => {
      state.operations.delete(key);
    }),
    getOperationByIdempotencyKey: vi.fn(async (key: string) => state.operations.get(key) || null),
    listV3Batches: vi.fn(async () => {
      return Array.from(state.batches.entries()).map(([batchId, b]) => ({
        chainId: TEST_CHAIN_ID,
        contractAddress: TEST_CONTRACT,
        batchId,
        ...b,
        status: b.status === BatchStatus.Closed ? "CLOSED" : "OPEN",
      }));
    }),
    getV3Batch: vi.fn(async (_c: number, _a: string, batchId: number) => {
      const b = state.batches.get(Number(batchId));
      return b
        ? {
            chainId: TEST_CHAIN_ID,
            contractAddress: TEST_CONTRACT,
            batchId,
            ...b,
            status: b.status === BatchStatus.Closed ? "CLOSED" : "OPEN",
          }
        : null;
    }),
    setV3BoxSscc: vi.fn(async (_c: number, _a: string, boxId: string, sscc: string) => {
      const b = state.boxes.get(boxId);
      if (b) b.sscc = sscc;
      return b || null;
    }),
    getV3Box: vi.fn(async (_c: number, _a: string, boxId: string) => {
      const b = state.boxes.get(String(boxId));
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
        updatedBlock: 50,
        updatedAt: new Date().toISOString(),
      };
    }),
    getV3BoxBySscc: vi.fn(async (_c: number, _a: string, sscc: string) => {
      for (const [boxId, b] of state.boxes.entries()) {
        if (b.sscc === sscc) {
          return {
            chainId: TEST_CHAIN_ID,
            contractAddress: TEST_CONTRACT,
            boxId,
            parentBoxId: "0",
            sscc,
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
            updatedBlock: 50,
            updatedAt: new Date().toISOString(),
          };
        }
      }
      return null;
    }),
    listV3Boxes: vi.fn(async (_c: number, _a: string, filter: any) => {
      const out: any[] = [];
      for (const [boxId, b] of state.boxes.entries()) {
        const statusStr =
          b.status === BoxStatus.Shipped
            ? "SHIPPED"
            : b.status === BoxStatus.Received
            ? "RECEIVED"
            : b.status === BoxStatus.Sealed
            ? "SEALED"
            : b.status === BoxStatus.Closed
            ? "CLOSED"
            : "OPEN";
        if (filter?.ownerAddress && b.owner !== filter.ownerAddress.toLowerCase()) continue;
        if (filter?.status && statusStr !== filter.status) continue;
        out.push({
          chainId: TEST_CHAIN_ID,
          contractAddress: TEST_CONTRACT,
          boxId,
          sscc: b.sscc ?? null,
          batchId: b.batchId,
          ownerAddress: b.owner,
          intendedReceiver: b.intendedReceiver === ethers.ZeroAddress.toLowerCase() ? null : b.intendedReceiver,
          status: statusStr,
          memberCount: b.memberCount,
        });
      }
      return out;
    }),
    getV3BoxActiveMembers: vi.fn(async (_c: number, _a: string, boxId: string) => {
      const set = state.boxMembers.get(String(boxId)) || new Set<string>();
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
    getV3Unit: vi.fn(async (_c: number, _a: string, uh: string) => {
      const u = state.units.get(uh.toLowerCase());
      if (!u) return null;
      const box = u.boxId && u.boxId !== "0" ? state.boxes.get(u.boxId) : null;
      return {
        chainId: TEST_CHAIN_ID,
        contractAddress: TEST_CONTRACT,
        unitHash: uh.toLowerCase(),
        batchId: u.batchId,
        status: u.status === UnitStatus.Sold ? "SOLD" : u.status === UnitStatus.Quarantined ? "QUARANTINED" : "ACTIVE",
        ownerAddress: u.owner,
        effectiveOwner: box ? box.owner : u.owner,
        boxId: u.boxId && u.boxId !== "0" ? u.boxId : null,
      };
    }),
    getV3UnitHistory: vi.fn(async (_c: number, _a: string, uh: string) => {
      return state.events
        .filter((e) => JSON.stringify(e.topics).includes(uh.slice(2)) || e.data.includes(uh.slice(2)))
        .map((e, i) => ({
          id: i + 1,
          eventName: e.eventName,
          txHash: e.transactionHash,
          blockNumber: e.blockNumber,
          logIndex: 0,
          batchId: null,
          boxId: null,
          actorAddress: null,
          targetAddress: null,
          createdAt: new Date().toISOString(),
        }));
    }),
    getPartnerReceivePolicy: vi.fn(async (tenantId: string, partnerAddress: string) => {
      const modes = state.policies.get(`${tenantId}:${partnerAddress.toLowerCase()}`) || ["VERIFIED"];
      return { tenantId, partnerAddress: partnerAddress.toLowerCase(), allowedModes: modes };
    }),
    createReceiveSession: vi.fn(async (opts: any) => {
      const sessionId = opts.sessionId || crypto.randomUUID();
      const rec = {
        sessionId,
        chainId: opts.chainId,
        contractAddress: opts.contractAddress,
        tenantId: opts.tenantId,
        boxId: opts.boxId,
        receiverAddress: opts.receiverAddress,
        mode: opts.mode,
        sampledTargets: opts.sampledTargets || [],
        scannedUnits: [],
        expectedCount: opts.expectedCount,
        status: "OPEN",
        txHash: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.sessions.set(sessionId, rec);
      return rec;
    }),
    getReceiveSession: vi.fn(async (sessionId: string) => state.sessions.get(sessionId) || null),
    addReceiveSessionScan: vi.fn(async (opts: any) => {
      const s = state.sessions.get(opts.sessionId);
      if (!s || s.tenantId !== opts.tenantId) return null;
      if (!s.scannedUnits.includes(opts.unitHash)) s.scannedUnits.push(opts.unitHash);
      return { ...s };
    }),
    escalateReceiveSession: vi.fn(async (sessionId: string, tenantId: string) => {
      const s = state.sessions.get(sessionId);
      if (!s || s.tenantId !== tenantId) return null;
      s.mode = "VERIFIED";
      return { ...s };
    }),
    updateReceiveSessionStatus: vi.fn(async (opts: any) => {
      const s = state.sessions.get(opts.sessionId);
      if (!s || s.tenantId !== opts.tenantId) return null;
      if (opts.expectedStatus && s.status !== opts.expectedStatus) return null;
      s.status = opts.status;
      if (opts.txHash) s.txHash = opts.txHash;
      return { ...s };
    }),
    updateSubmittingReceiveSessionByBox: vi.fn(async (opts: any) => {
      for (const s of state.sessions.values()) {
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
  };
});

async function signFwd(wallet: ethers.Wallet, method: string, args: any[]) {
  const data = v3Interface.encodeFunctionData(method, args);
  const nonce = state.forwarderNonces.get(wallet.address.toLowerCase()) ?? BigInt(0);
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const gas = 450_000;
  const domain = {
    name: "PharmaTreeForwarder",
    version: "1",
    chainId: BigInt(TEST_CHAIN_ID),
    verifyingContract: ethers.getAddress(TEST_FORWARDER),
  };
  const signature = await wallet.signTypedData(domain, FORWARD_REQUEST_EIP712_TYPES, {
    from: wallet.address,
    to: TEST_CONTRACT,
    value: BigInt(0),
    gas: BigInt(gas),
    nonce,
    deadline,
    data,
  });
  return {
    from: wallet.address,
    to: TEST_CONTRACT,
    value: 0,
    gas,
    nonce: Number(nonce),
    deadline,
    data,
    signature,
  };
}

describe("Milestone M3b: Full v3 Lifecycle, Receive Modes, POS Verify/Sell & QA Flows", () => {
  const tenantKey = "pt_flow_tenant_key_999";

  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitStore();
    simulateRedisError(false);
    resetTenantQuotaMemory();
    resetInMemorySeals();
    resetInMemorySealAttempts();
    resetInMemoryIncidents();
    process.env.APP_ENV = "test";
    process.env.SIGNER_ENCRYPTION_KEY = TEST_ENC_KEY;

    state.roles.clear();
    state.batches.clear();
    state.boxes.clear();
    state.units.clear();
    state.boxMembers.clear();
    state.events = [];
    state.operations.clear();
    state.sessions.clear();
    state.policies.clear();
    state.signers.clear();
    state.signerAudit = [];
    state.incidents = [];
    state.batchCounter = 0;
    state.forwarderNonces.clear();

    state.roles.set(mfrWallet.address.toLowerCase(), new Set([MANUFACTURER_ROLE]));
    state.roles.set(handlerWallet.address.toLowerCase(), new Set([HANDLER_ROLE]));
    state.roles.set(pharmacyWallet.address.toLowerCase(), new Set([HANDLER_ROLE, DISPENSER_ROLE]));
    state.roles.set(qaWallet.address.toLowerCase(), new Set([QA_ROLE]));

    registerTenantInMemory({
      id: "tenant-flow",
      name: "Flow Test Tenant",
      apiKeyHash: hashApiKey(tenantKey),
      tier: "enterprise",
      dailyQuota: 1000,
      allowedVendors: ["*"],
      status: "active",
    });

    // Register managed POS signer for pharmacyWallet
    state.signers.set(`tenant-flow:${pharmacyWallet.address.toLowerCase()}`, {
      status: "ACTIVE",
      envelope: encryptSignerPrivateKey(
        pharmacyWallet.privateKey,
        "tenant-flow",
        pharmacyWallet.address,
        TEST_ENC_KEY
      ),
    });
  });

  afterEach(() => {
    delete process.env.SIGNER_ENCRYPTION_KEY;
    resetInMemorySeals();
    resetInMemorySealAttempts();
    resetInMemoryIncidents();
  });

  it("1. End-to-end Manufacturer -> Box Pack/SSCC -> Ship -> Cancel -> Re-ship -> VERIFIED Receive (with swapped unit & exception) -> POS Verify & Sell (managed signer) -> Sale Status -> History", async () => {
    const gtin = "00300123456789";
    const lot = "LOT-V3-2026";
    const expiry = Math.floor(Date.now() / 1000) + 86400 * 365;
    const serial1 = "SNABCDEFGHJKMNPQRS11";
    const serial2 = "SNABCDEFGHJKMNPQRS22";
    const uh1 = computeSerialHash(gtin, lot, serial1).toLowerCase();
    const uh2 = computeSerialHash(gtin, lot, serial2).toLowerCase();

    // 1. Create Batch
    const { POST: createBatchPost } = await import("../src/app/api/v3/manufacturer/batches/route");
    const { GET: listBatchesGet } = await import("../src/app/api/v3/batches/route");
    const { GET: getBatchGet } = await import("../src/app/api/v3/batches/[batchId]/route");
    const { POST: regUnitsPost } = await import("../src/app/api/v3/manufacturer/batches/[batchId]/register-units/route");
    const { POST: closeBatchPost } = await import("../src/app/api/v3/manufacturer/batches/[batchId]/close/route");

    const gtinHash = ethers.keccak256(ethers.toUtf8Bytes(gtin)).toLowerCase();
    const lotHash = ethers.keccak256(ethers.toUtf8Bytes(lot)).toLowerCase();

    const cbRes = await createBatchPost(
      new NextRequest("http://localhost:3000/api/v3/manufacturer/batches", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "cb-1" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          gtin,
          lot,
          expiry,
          declaredCount: 10,
          forwardRequest: await signFwd(mfrWallet, "createBatch", [gtinHash, lotHash, BigInt(expiry), BigInt(10)]),
        }),
      })
    );
    expect(cbRes.status).toBe(200);
    const cbJson = await cbRes.json();
    expect(cbJson.batchId).toBe(1);

    expect((await (await listBatchesGet(new NextRequest("http://localhost:3000/api/v3/batches"))).json()).batches.length).toBe(1);
    expect((await (await getBatchGet(new NextRequest("http://localhost:3000/api/v3/batches/1"), { params: Promise.resolve({ batchId: "1" }) })).json()).batch.batchId).toBe(1);

    // 2. Register 2 Units + issueSeals: true
    const ruRes = await regUnitsPost(
      new NextRequest("http://localhost:3000/api/v3/manufacturer/batches/1/register-units", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "ru-1" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          gtin,
          lot,
          units: [{ serial: serial1 }, { serial: serial2 }],
          issueSeals: true,
          forwardRequest: await signFwd(mfrWallet, "registerUnits", [BigInt(1), [uh1, uh2]]),
        }),
      }),
      { params: Promise.resolve({ batchId: "1" }) }
    );
    expect(ruRes.status).toBe(200);
    const ruJson = await ruRes.json();
    expect(ruJson.registeredCount).toBe(2);
    expect(ruJson.seals.length).toBe(2);
    const secret1 = ruJson.seals[0].secret;
    expect(secret1).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
    // Plaintext seal secrets must NOT be saved into v3_operations.responsePayload
    expect(JSON.stringify(state.operations.get("tenant-flow:ru-1")?.responsePayload)).not.toContain(secret1);

    // 3. Create Box + SSCC, Add Units via SSCC, Seal, Ship -> Cancel -> Re-ship
    const { POST: createBoxPost, GET: listBoxesGet } = await import("../src/app/api/v3/boxes/route");
    const { GET: publicBoxGet } = await import("../src/app/api/v3/boxes/[boxId]/route");
    const { POST: addUnitsPost } = await import("../src/app/api/v3/boxes/[boxId]/add-units/route");
    const { POST: sealBoxPost } = await import("../src/app/api/v3/boxes/[boxId]/seal/route");
    const { POST: shipBoxPost } = await import("../src/app/api/v3/boxes/[boxId]/ship/route");
    const { POST: cancelShipPost } = await import("../src/app/api/v3/boxes/[boxId]/cancel-shipment/route");

    const boxId = "5555666677778888";
    const sscc = generateSscc18(boxId, "0614141");
    const boxRes = await createBoxPost(
      new NextRequest("http://localhost:3000/api/v3/boxes", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "box-1" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          boxId,
          sscc,
          forwardRequest: await signFwd(mfrWallet, "createBox", [BigInt(boxId)]),
        }),
      })
    );
    expect(boxRes.status).toBe(200);
    expect((await boxRes.json()).sscc).toBe(sscc);

    // Public resolver via SSCC works and omits box_members
    const pubBox = await (await publicBoxGet(new NextRequest(`http://localhost:3000/api/v3/boxes/${sscc}`), { params: Promise.resolve({ boxId: sscc }) })).json();
    expect(pubBox.boxId).toBe(boxId);
    expect(pubBox.sscc).toBe(sscc);

    const listBoxesRes = await (await listBoxesGet(new NextRequest("http://localhost:3000/api/v3/boxes", { headers: { "x-tenant-key": tenantKey } }))).json();
    expect(listBoxesRes.boxes.length).toBe(1);

    // Add both units using SSCC
    const addRes = await addUnitsPost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${sscc}/add-units`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "add-1" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          unitHashes: [uh1, uh2],
          forwardRequest: await signFwd(mfrWallet, "addUnits", [BigInt(boxId), [uh1, uh2]]),
        }),
      }),
      { params: Promise.resolve({ boxId: sscc }) }
    );
    expect(addRes.status).toBe(200);

    // POS Verify while Open/Sealed blocks dispense
    const { POST: posVerifyPost } = await import("../src/app/api/v3/pos/verify/route");
    const openVerify = await posVerifyPost(
      new NextRequest("http://localhost:3000/api/v3/pos/verify", {
        method: "POST",
        body: JSON.stringify({ gtin, lot, serial: serial1 }),
      })
    );
    expect(openVerify.status).toBe(200);
    const openVJson = await openVerify.json();
    expect(openVJson.authentic).toBe(true);
    expect(openVJson.dispensable).toBe(false);
    expect(openVJson.blockReason).toBe("BOX_NOT_RECEIVED");

    // Seal & Ship to wrong receiver, Cancel, Re-ship to pharmacyWallet
    await sealBoxPost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId}/seal`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "seal-1" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          forwardRequest: await signFwd(mfrWallet, "sealBox", [BigInt(boxId)]),
        }),
      }),
      { params: Promise.resolve({ boxId }) }
    );

    await shipBoxPost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId}/ship`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "ship-wrong" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          receiverAddress: handlerWallet.address,
          forwardRequest: await signFwd(mfrWallet, "shipBox", [BigInt(boxId), handlerWallet.address]),
        }),
      }),
      { params: Promise.resolve({ boxId }) }
    );

    const cancelRes = await cancelShipPost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId}/cancel-shipment`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "cancel-1" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          forwardRequest: await signFwd(mfrWallet, "cancelShipment", [BigInt(boxId)]),
        }),
      }),
      { params: Promise.resolve({ boxId }) }
    );
    expect((await cancelRes.json()).restoredStatus).toBe("SEALED");

    const shipRes = await shipBoxPost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId}/ship`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "ship-2" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          receiverAddress: pharmacyWallet.address,
          forwardRequest: await signFwd(mfrWallet, "shipBox", [BigInt(boxId), pharmacyWallet.address]),
        }),
      }),
      { params: Promise.resolve({ boxId }) }
    );
    expect((await shipRes.json()).intendedReceiver).toBe(pharmacyWallet.address.toLowerCase());

    // POS Verify while Shipped blocks with IN_TRANSIT_PENDING_ACCEPTANCE
    const shipVerify = await (
      await posVerifyPost(
        new NextRequest("http://localhost:3000/api/v3/pos/verify", {
          method: "POST",
          body: JSON.stringify({ unitHash: uh1 }),
        })
      )
    ).json();
    expect(shipVerify.dispensable).toBe(false);
    expect(shipVerify.blockReason).toBe("IN_TRANSIT_PENDING_ACCEPTANCE");

    // 4. Receive Session (VERIFIED): scan uh1, scan swapped foreign unit (logged, never added to exceptionUnits), finish with managed signer (uh2 quarantined as exception)
    const { POST: openSessionPost } = await import("../src/app/api/v3/receive/sessions/route");
    const { GET: getSessionGet } = await import("../src/app/api/v3/receive/sessions/[sessionId]/route");
    const { POST: scanSessionPost } = await import("../src/app/api/v3/receive/sessions/[sessionId]/scan/route");
    const { POST: finishSessionPost } = await import("../src/app/api/v3/receive/sessions/[sessionId]/finish/route");

    const openSessRes = await openSessionPost(
      new NextRequest("http://localhost:3000/api/v3/receive/sessions", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey },
        body: JSON.stringify({
          boxId,
          receiverAddress: pharmacyWallet.address,
          mode: "VERIFIED",
        }),
      })
    );
    expect(openSessRes.status).toBe(201);
    const { session } = await openSessRes.json();

    // Scan valid uh1
    const scan1 = await scanSessionPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${session.sessionId}/scan`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey },
        body: JSON.stringify({ gtin, lot, serial: serial1 }),
      }),
      { params: Promise.resolve({ sessionId: session.sessionId }) }
    );
    expect(scan1.status).toBe(200);
    expect((await scan1.json()).matched).toBe(true);

    // Scan swapped non-member unit -> alert & incident logged, NEVER added to exceptionUnits
    const foreignHash = ethers.keccak256(ethers.toUtf8Bytes("SWAPPED_FOREIGN_UNIT")).toLowerCase();
    const swapRes = await scanSessionPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${session.sessionId}/scan`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey },
        body: JSON.stringify({ unitHash: foreignHash }),
      }),
      { params: Promise.resolve({ sessionId: session.sessionId }) }
    );
    expect(swapRes.status).toBe(400);
    const swapJson = await swapRes.json();
    expect(swapJson.alert).toBe(true);
    expect(swapJson.reason).toBe("NON_MEMBER_SWAPPED_UNIT");
    expect(swapJson.addedToExceptions).toBe(false);
    expect(state.incidents.length).toBe(1);

    const sessGetJson = await (
      await getSessionGet(
        new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${session.sessionId}`, {
          headers: { "x-tenant-key": tenantKey },
        }),
        { params: Promise.resolve({ sessionId: session.sessionId }) }
      )
    ).json();
    expect(sessGetJson.missingUnits).toEqual([uh2]);

    // Finish session using managed signer vault -> uh2 quarantined, uh1 accepted!
    const finishRes = await finishSessionPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${session.sessionId}/finish`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "rcv-finish-1" },
        body: JSON.stringify({
          useManagedSigner: true,
          reason: "1 unit missing from carton",
        }),
      }),
      { params: Promise.resolve({ sessionId: session.sessionId }) }
    );
    expect(finishRes.status).toBe(200);
    const finishJson = await finishRes.json();
    expect(finishJson.acceptedCount).toBe(1);
    expect(finishJson.exceptionUnits).toEqual([uh2]);
    expect(finishJson.exceptionUnits).not.toContain(foreignHash);

    // 5. POS Verify uh1 (Received box + valid scratch secret -> authentic & dispensable!)
    const posOk = await posVerifyPost(
      new NextRequest("http://localhost:3000/api/v3/pos/verify", {
        method: "POST",
        body: JSON.stringify({
          unitHash: uh1,
          gtin,
          lot,
          serial: serial1,
          vendorAddress: pharmacyWallet.address,
          scratchSecret: secret1,
        }),
      })
    );
    expect(posOk.status).toBe(200);
    const posOkJson = await posOk.json();
    expect(posOkJson.authentic).toBe(true);
    expect(posOkJson.dispensable).toBe(true);
    expect(posOkJson.tamperSealStatus).toBe("verified");
    expect(posOkJson.boxStatus).toBe("RECEIVED");

    // Uniform 404 on PT1 mismatch or nonexistent unitHash
    const posBadSerial = await posVerifyPost(
      new NextRequest("http://localhost:3000/api/v3/pos/verify", {
        method: "POST",
        body: JSON.stringify({ unitHash: uh1, gtin, lot, serial: "WRONG-SERIAL" }),
      })
    );
    const posMissing = await posVerifyPost(
      new NextRequest("http://localhost:3000/api/v3/pos/verify", {
        method: "POST",
        body: JSON.stringify({ unitHash: ethers.keccak256(ethers.toUtf8Bytes("NOPE")) }),
      })
    );
    expect(posBadSerial.status).toBe(404);
    expect(posMissing.status).toBe(404);
    expect((await posBadSerial.json()).reason).toBe("UNIT_NOT_FOUND");
    expect((await posMissing.json()).reason).toBe("UNIT_NOT_FOUND");

    // 6. POS Sell via Managed POS Signer (signForwardRequestWithVault) + Idempotency Replay + sale-status
    const { POST: posSellPost } = await import("../src/app/api/v3/pos/sell/route");
    const { GET: saleStatusGet } = await import("../src/app/api/v3/pos/sale-status/route");

    const sellRes = await posSellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "pos-sell-1" },
        body: JSON.stringify({
          vendorAddress: pharmacyWallet.address,
          unitHash: uh1,
          gtin,
          lot,
          serial: serial1,
          useManagedSigner: true,
        }),
      })
    );
    expect(sellRes.status).toBe(200);
    const sellJson = await sellRes.json();
    expect(sellJson.success).toBe(true);
    expect(sellJson.unitHash).toBe(uh1);
    expect(sellJson.boxClosed).toBe(true);
    expect(state.signerAudit.length).toBe(2); // 1 ReceiveBox + 1 SELL

    // Replay same idempotency-key -> X-Idempotency-Replay: true
    const replaySellRes = await posSellPost(
      new NextRequest("http://localhost:3000/api/v3/pos/sell", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "pos-sell-1" },
        body: JSON.stringify({
          vendorAddress: pharmacyWallet.address,
          unitHash: uh1,
          gtin,
          lot,
          serial: serial1,
          useManagedSigner: true,
        }),
      })
    );
    expect(replaySellRes.status).toBe(200);
    expect(replaySellRes.headers.get("x-idempotency-replay")).toBe("true");

    // sale-status confirms MINED
    const statusJson = await (
      await saleStatusGet(
        new NextRequest("http://localhost:3000/api/v3/pos/sale-status?idempotencyKey=pos-sell-1", {
          headers: { "x-tenant-key": tenantKey },
        })
      )
    ).json();
    expect(statusJson.status).toBe("MINED");
    expect(statusJson.outcome).toBe("confirmed");

    // 7. Unit History & Close Batch
    const { GET: historyGet } = await import("../src/app/api/v3/units/[unitHash]/history/route");
    const histRes = await historyGet(
      new NextRequest(`http://localhost:3000/api/v3/units/${uh1}/history`),
      { params: Promise.resolve({ unitHash: uh1 }) }
    );
    expect(histRes.status).toBe(200);
    const histJson = await histRes.json();
    expect(histJson.unit.status).toBe("SOLD");
    expect(histJson.history.length).toBeGreaterThan(0);
    expect(JSON.stringify(histJson)).not.toContain(serial1);

    const closeRes = await closeBatchPost(
      new NextRequest("http://localhost:3000/api/v3/manufacturer/batches/1/close", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "close-1" },
        body: JSON.stringify({
          actorAddress: mfrWallet.address,
          forwardRequest: await signFwd(mfrWallet, "closeBatch", [BigInt(1)]),
        }),
      }),
      { params: Promise.resolve({ batchId: "1" }) }
    );
    expect((await closeRes.json()).status).toBe("CLOSED");
  });

  it("2. Enforces v3_partner_receive_policies allow-list for SAMPLED/ACCEPT_ALL, blocks incomplete SAMPLED finish, and supports escalate -> VERIFIED", async () => {
    const expiry = Math.floor(Date.now() / 1000) + 86400;
    const uh1 = ethers.keccak256(ethers.toUtf8Bytes("SAMPLED-U1")).toLowerCase();
    const uh2 = ethers.keccak256(ethers.toUtf8Bytes("SAMPLED-U2")).toLowerCase();
    const boxId = "99112233";

    state.batches.set(1, {
      gtinHash: ethers.keccak256(ethers.toUtf8Bytes("G")),
      lotHash: ethers.keccak256(ethers.toUtf8Bytes("L")),
      manufacturer: mfrWallet.address.toLowerCase(),
      expiry,
      status: BatchStatus.Open,
      recalled: false,
      declaredCount: 10,
      registeredCount: 2,
      activeCount: 2,
      soldCount: 0,
      quarantinedCount: 0,
      recallClearPending: false,
      recallClearAfter: 0,
    });
    state.boxes.set(boxId, {
      owner: mfrWallet.address.toLowerCase(),
      intendedReceiver: pharmacyWallet.address.toLowerCase(),
      batchId: 1,
      memberCount: 2,
      status: BoxStatus.Shipped,
      preShipStatus: BoxStatus.Sealed,
      receiveNonce: BigInt(0),
      parentBoxId: "0",
    });
    state.units.set(uh1, { batchId: 1, owner: mfrWallet.address.toLowerCase(), boxId, status: UnitStatus.Active, expiry });
    state.units.set(uh2, { batchId: 1, owner: mfrWallet.address.toLowerCase(), boxId, status: UnitStatus.Active, expiry });
    state.boxMembers.set(boxId, new Set([uh1, uh2]));

    const { POST: openSessionPost } = await import("../src/app/api/v3/receive/sessions/route");
    const { POST: escalatePost } = await import("../src/app/api/v3/receive/sessions/[sessionId]/escalate/route");
    const { POST: finishPost } = await import("../src/app/api/v3/receive/sessions/[sessionId]/finish/route");

    // 1. Disallowed SAMPLED / ACCEPT_ALL fails with 403 RECEIVE_MODE_NOT_ALLOWED
    const deniedSample = await openSessionPost(
      new NextRequest("http://localhost:3000/api/v3/receive/sessions", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey },
        body: JSON.stringify({ boxId, receiverAddress: pharmacyWallet.address, mode: "SAMPLED" }),
      })
    );
    expect(deniedSample.status).toBe(403);
    expect((await deniedSample.json()).error).toBe("RECEIVE_MODE_NOT_ALLOWED");

    const deniedAcceptAll = await openSessionPost(
      new NextRequest("http://localhost:3000/api/v3/receive/sessions", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey },
        body: JSON.stringify({ boxId, receiverAddress: pharmacyWallet.address, mode: "ACCEPT_ALL" }),
      })
    );
    expect(deniedAcceptAll.status).toBe(403);

    // 2. Allow SAMPLED & ACCEPT_ALL in policy -> open SAMPLED session
    state.policies.set(`tenant-flow:${pharmacyWallet.address.toLowerCase()}`, ["VERIFIED", "SAMPLED", "ACCEPT_ALL"]);

    const allowedSample = await openSessionPost(
      new NextRequest("http://localhost:3000/api/v3/receive/sessions", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey },
        body: JSON.stringify({ boxId, receiverAddress: pharmacyWallet.address, mode: "SAMPLED", sampleCount: 1 }),
      })
    );
    expect(allowedSample.status).toBe(201);
    const { session } = await allowedSample.json();
    expect(session.sampledTargets.length).toBe(1);

    // 3. Finishing SAMPLED without scanning sample target is refused (400 SAMPLED_INCOMPLETE)
    const incompleteFinish = await finishPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${session.sessionId}/finish`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "samp-inc-1" },
        body: JSON.stringify({ useManagedSigner: true }),
      }),
      { params: Promise.resolve({ sessionId: session.sessionId }) }
    );
    expect(incompleteFinish.status).toBe(400);
    expect((await incompleteFinish.json()).error).toBe("SAMPLED_INCOMPLETE");

    // 4. Escalate SAMPLED -> VERIFIED and finish (both unscanned units quarantined as exceptions)
    const escRes = await escalatePost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${session.sessionId}/escalate`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey },
        body: JSON.stringify({ action: "escalate" }),
      }),
      { params: Promise.resolve({ sessionId: session.sessionId }) }
    );
    expect(escRes.status).toBe(200);
    expect((await escRes.json()).session.mode).toBe("VERIFIED");

    const escFinish = await finishPost(
      new NextRequest(`http://localhost:3000/api/v3/receive/sessions/${session.sessionId}/finish`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "samp-esc-fin-1" },
        body: JSON.stringify({ useManagedSigner: true, reason: "Sample check failed" }),
      }),
      { params: Promise.resolve({ sessionId: session.sessionId }) }
    );
    expect(escFinish.status).toBe(200);
    const escFinJson = await escFinish.json();
    expect(escFinJson.exceptionUnits.length).toBe(2);
    expect(escFinJson.boxClosed).toBe(true);
  });

  it("3. QA routes (quarantine, release-quarantine, recall-batch, propose-clear-recall, cancel-clear-recall, reopen-batch) & remove-units work end-to-end", async () => {
    const expiry = Math.floor(Date.now() / 1000) + 86400;
    const uh = ethers.keccak256(ethers.toUtf8Bytes("QA-UNIT-1")).toLowerCase();
    const boxId = "445566";

    state.batches.set(1, {
      gtinHash: ethers.keccak256(ethers.toUtf8Bytes("G")),
      lotHash: ethers.keccak256(ethers.toUtf8Bytes("L")),
      manufacturer: mfrWallet.address.toLowerCase(),
      expiry,
      status: BatchStatus.Closed,
      recalled: false,
      declaredCount: 10,
      registeredCount: 1,
      activeCount: 1,
      soldCount: 0,
      quarantinedCount: 0,
      recallClearPending: false,
      recallClearAfter: 0,
    });
    state.boxes.set(boxId, {
      owner: pharmacyWallet.address.toLowerCase(),
      intendedReceiver: ethers.ZeroAddress.toLowerCase(),
      batchId: 1,
      memberCount: 1,
      status: BoxStatus.Received,
      preShipStatus: BoxStatus.Sealed,
      receiveNonce: BigInt(1),
      parentBoxId: "0",
    });
    state.units.set(uh, { batchId: 1, owner: pharmacyWallet.address.toLowerCase(), boxId, status: UnitStatus.Active, expiry });
    state.boxMembers.set(boxId, new Set([uh]));

    const { POST: removePost } = await import("../src/app/api/v3/boxes/[boxId]/remove-units/route");
    const { POST: quarantinePost } = await import("../src/app/api/v3/qa/quarantine/route");
    const { POST: releasePost } = await import("../src/app/api/v3/qa/release-quarantine/route");
    const { POST: recallPost } = await import("../src/app/api/v3/qa/recall-batch/route");
    const { POST: proposePost } = await import("../src/app/api/v3/qa/propose-clear-recall/route");
    const { POST: cancelClearPost } = await import("../src/app/api/v3/qa/cancel-clear-recall/route");
    const { POST: reopenPost } = await import("../src/app/api/v3/qa/reopen-batch/route");

    // Remove unit from Received box -> auto closes empty box
    const remRes = await removePost(
      new NextRequest(`http://localhost:3000/api/v3/boxes/${boxId}/remove-units`, {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "rem-1" },
        body: JSON.stringify({
          actorAddress: pharmacyWallet.address,
          unitHashes: [uh],
          forwardRequest: await signFwd(pharmacyWallet, "removeUnits", [BigInt(boxId), [uh]]),
        }),
      }),
      { params: Promise.resolve({ boxId }) }
    );
    expect((await remRes.json()).boxClosed).toBe(true);

    const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("Inspection")).toLowerCase();
    const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes("LabClean")).toLowerCase();

    const qRes = await quarantinePost(
      new NextRequest("http://localhost:3000/api/v3/qa/quarantine", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "qa-q-1" },
        body: JSON.stringify({
          actorAddress: qaWallet.address,
          unitHashes: [uh],
          reasonHash,
          forwardRequest: await signFwd(qaWallet, "quarantine", [[uh], reasonHash]),
        }),
      })
    );
    expect((await qRes.json()).quarantinedCount).toBe(1);

    const relRes = await releasePost(
      new NextRequest("http://localhost:3000/api/v3/qa/release-quarantine", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "qa-rel-1" },
        body: JSON.stringify({
          actorAddress: qaWallet.address,
          unitHashes: [uh],
          evidenceHash,
          forwardRequest: await signFwd(qaWallet, "releaseQuarantine", [[uh], evidenceHash]),
        }),
      })
    );
    expect((await relRes.json()).releasedCount).toBe(1);

    const recRes = await recallPost(
      new NextRequest("http://localhost:3000/api/v3/qa/recall-batch", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "qa-rec-1" },
        body: JSON.stringify({
          actorAddress: qaWallet.address,
          batchId: 1,
          reasonHash,
          forwardRequest: await signFwd(qaWallet, "recallBatch", [BigInt(1), reasonHash]),
        }),
      })
    );
    expect((await recRes.json()).recalled).toBe(true);

    const propRes = await proposePost(
      new NextRequest("http://localhost:3000/api/v3/qa/propose-clear-recall", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "qa-prop-1" },
        body: JSON.stringify({
          actorAddress: qaWallet.address,
          batchId: 1,
          evidenceHash,
          forwardRequest: await signFwd(qaWallet, "proposeClearRecall", [BigInt(1), evidenceHash]),
        }),
      })
    );
    expect((await propRes.json()).executeAfter).toBeGreaterThan(0);

    const canRes = await cancelClearPost(
      new NextRequest("http://localhost:3000/api/v3/qa/cancel-clear-recall", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "qa-can-1" },
        body: JSON.stringify({
          actorAddress: qaWallet.address,
          batchId: 1,
          forwardRequest: await signFwd(qaWallet, "cancelClearRecall", [BigInt(1)]),
        }),
      })
    );
    expect((await canRes.json()).recallClearPending).toBe(false);

    const reopRes = await reopenPost(
      new NextRequest("http://localhost:3000/api/v3/qa/reopen-batch", {
        method: "POST",
        headers: { "x-tenant-key": tenantKey, "idempotency-key": "qa-reopen-1" },
        body: JSON.stringify({
          actorAddress: qaWallet.address,
          batchId: 1,
          reasonHash,
          forwardRequest: await signFwd(qaWallet, "reopenBatch", [BigInt(1), reasonHash]),
        }),
      })
    );
    expect((await reopRes.json()).status).toBe("OPEN");
  });
});
