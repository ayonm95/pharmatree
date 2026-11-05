import { describe, it, expect, vi, beforeEach } from "vitest";
import { evaluateTiers } from "../src/lib/tierEvaluator";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import {
  registerTenantInMemory,
  hashApiKey,
  resetTenantQuotaMemory,
} from "../src/lib/tenantAuth";
import { resetInMemorySales } from "../src/lib/db";
import { normalizeSerial } from "../src/lib/serial";
import { POST as posVerifyHandler } from "../src/app/api/pos/verify/route";
import { POST as posSellHandler } from "../src/app/api/pos/sell/route";

const TEST_TENANT_ID = "status-gating-tenant";
const TEST_API_KEY = "status-gating-api-key-2026";
const PHARMACY_ADDR = "0xe88aD6Eb849f57Eab90c5C6A0350a4901B85540b";
const MFR_ADDR = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
const UNRELATED_VENDOR = "0x8888888888888888888888888888888888888888";

const SERIAL_8 = "B8N2XJDCMN47KM60M55A";
const SERIAL_8_HASH = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(SERIAL_8)));
const SERIAL_9 = "Y3HJ0SH82SMS3JNW2KXG";
const SERIAL_9_HASH = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(SERIAL_9)));
const SERIAL_10 = "3VWXZ4BDNP3VKYDMZV6P";
const SERIAL_10_HASH = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(SERIAL_10)));

vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: () => ({
      unitCounter: vi.fn().mockResolvedValue(BigInt(10)),
      recalledRoots: vi.fn().mockResolvedValue(false),
      unitBySerialHash: vi.fn().mockImplementation((hash: string) => {
        if (hash === SERIAL_8_HASH) return Promise.resolve(BigInt(8));
        if (hash === SERIAL_9_HASH) return Promise.resolve(BigInt(9));
        if (hash === SERIAL_10_HASH) return Promise.resolve(BigInt(10));
        return Promise.resolve(BigInt(0));
      }),
      getUnitDetails: vi.fn().mockImplementation((id: number | bigint) => {
        const numId = Number(id);
        if (numId === 9) {
          return Promise.resolve({
            parentId: BigInt(0),
            rootId: BigInt(9),
            level: BigInt(3),
            manufacturer: MFR_ADDR,
            currentOwner: MFR_ADDR,
            pendingReceiver: PHARMACY_ADDR,
            quantity: BigInt(10),
            status: 1, // PendingTransfer
            metadata: "Cold-Chain Insulin Glargine, 10 tablets",
            serialHash: SERIAL_9_HASH,
            expiry: BigInt(1893456000),
            isRecalled: false,
          });
        }
        if (numId === 10) {
          return Promise.resolve({
            parentId: BigInt(0),
            rootId: BigInt(10),
            level: BigInt(3),
            manufacturer: MFR_ADDR,
            currentOwner: PHARMACY_ADDR,
            pendingReceiver: ethers.ZeroAddress,
            quantity: BigInt(30),
            status: 3, // Rejected
            metadata: "Doxycycline 100mg, 30 capsules",
            serialHash: SERIAL_10_HASH,
            expiry: BigInt(1893456000),
            isRecalled: false,
          });
        }
        return Promise.resolve({
          parentId: BigInt(0),
          rootId: BigInt(8),
          level: BigInt(3),
          manufacturer: MFR_ADDR,
          currentOwner: PHARMACY_ADDR,
          pendingReceiver: ethers.ZeroAddress,
          quantity: BigInt(20),
          status: 0, // Active
          metadata: "Ibuprofen 400mg, 20 tablets",
          serialHash: SERIAL_8_HASH,
          expiry: BigInt(1893456000),
          isRecalled: false,
        });
      }),
      isDispenser: vi.fn().mockResolvedValue(true),
      markAsSold: Object.assign(
        vi.fn().mockResolvedValue({
          hash: "0x1234567890123456789012345678901234567890123456789012345678901234",
          wait: vi.fn().mockResolvedValue({ status: 1 }),
        }),
        {
          staticCall: vi.fn().mockResolvedValue(undefined),
        }
      ),
    }),
    getPharmaTreeForwarderContract: () => ({
      verify: vi.fn().mockResolvedValue(true),
      execute: Object.assign(
        vi.fn().mockResolvedValue({
          hash: "0x1234567890123456789012345678901234567890123456789012345678901234",
          wait: vi.fn().mockResolvedValue({ status: 1 }),
        }),
        {
          staticCall: vi.fn().mockResolvedValue(undefined),
        }
      ),
    }),
  };
});

vi.mock("@/lib/rpc", () => ({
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
}));

describe("POS Status Gating & In-Transit Handling (Step 1.12)", () => {
  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.RELAYER_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    process.env.DEMO_SANDBOX_ENABLED = "true";
    resetTenantQuotaMemory();
    resetInMemorySales();

    registerTenantInMemory({
      id: TEST_TENANT_ID,
      name: "Status Gating Pharmacy",
      apiKeyHash: hashApiKey(TEST_API_KEY),
      tier: "enterprise",
      dailyQuota: 50,
      allowedVendors: [PHARMACY_ADDR.toLowerCase(), MFR_ADDR.toLowerCase()],
      status: "active",
    });
  });

  const baseUnit = {
    parentId: "0",
    rootId: "1",
    level: 3,
    manufacturer: MFR_ADDR,
    currentOwner: PHARMACY_ADDR,
    pendingReceiver: "",
    status: 0, // Active
    quantity: "20",
    metadata: "Ibuprofen 400mg, 20 tablets",
  };

  describe("Tier Evaluator Status Matrix & Dual Audience", () => {
    it("Status 0 (Active, in-stock): returns dispensable: true, authentic: true, blockReason: null", () => {
      const res = evaluateTiers({
        unitId: 8,
        totalUnitsOnChain: BigInt(10),
        unit: baseUnit,
        vendorAddress: PHARMACY_ADDR,
        audience: "pos",
      });

      expect(res.authentic).toBe(true);
      expect(res.dispensable).toBe(true);
      expect(res.blockReason).toBeNull();
      expect(res.tierFailed).toBeNull();
      expect(res.tiers.tier2_unsold).toBe(true);
    });

    it("Status 0 with diversion (different vendor): returns dispensable: false, blockReason: CUSTODY_DIVERSION", () => {
      const res = evaluateTiers({
        unitId: 8,
        totalUnitsOnChain: BigInt(10),
        unit: baseUnit,
        vendorAddress: UNRELATED_VENDOR,
        audience: "pos",
      });

      expect(res.authentic).toBe(true);
      expect(res.dispensable).toBe(false);
      expect(res.blockReason).toBe("CUSTODY_DIVERSION");
      expect(res.diversionDetected).toBe(true);
    });

    it("Status 1 (PendingTransfer): authentic: true, tierFailed: null, dispensable: false, blockReason: IN_TRANSIT_PENDING_ACCEPTANCE", () => {
      const inTransitUnit = {
        ...baseUnit,
        currentOwner: MFR_ADDR,
        pendingReceiver: PHARMACY_ADDR,
        status: 1,
      };

      const resPos = evaluateTiers({
        unitId: 9,
        totalUnitsOnChain: BigInt(10),
        unit: inTransitUnit,
        vendorAddress: PHARMACY_ADDR,
        audience: "pos",
      });

      expect(resPos.authentic).toBe(true);
      expect(resPos.tierFailed).toBeNull();
      expect(resPos.dispensable).toBe(false);
      expect(resPos.blockReason).toBe("IN_TRANSIT_PENDING_ACCEPTANCE");
      expect(resPos.tiers.tier2_unsold).toBe(true);
      expect(resPos.message).toContain("Unit in transit: Dispatched and awaiting delivery acceptance");

      // Consumer audience receives non-POS custody notice
      const resConsumer = evaluateTiers({
        unitId: 9,
        totalUnitsOnChain: BigInt(10),
        unit: inTransitUnit,
        vendorAddress: PHARMACY_ADDR,
        audience: "consumer",
      });

      expect(resConsumer.authentic).toBe(true);
      expect(resConsumer.tierFailed).toBeNull();
      expect(resConsumer.dispensable).toBe(false);
      expect(resConsumer.message).toContain("CUSTODY NOTICE: This medication is recorded in transit on the blockchain");
    });

    it("Status 2 (Sold): authentic: false, tierFailed: 2, dispensable: false, blockReason: ALREADY_SOLD_REPLAY", () => {
      const soldUnit = {
        ...baseUnit,
        status: 2,
      };

      const res = evaluateTiers({
        unitId: 2,
        totalUnitsOnChain: BigInt(10),
        unit: soldUnit,
        vendorAddress: PHARMACY_ADDR,
        audience: "pos",
      });

      expect(res.authentic).toBe(false);
      expect(res.tierFailed).toBe(2);
      expect(res.dispensable).toBe(false);
      expect(res.blockReason).toBe("ALREADY_SOLD_REPLAY");
    });

    it("Status 3 (Rejected): authentic: false, tierFailed: 4, dispensable: false, blockReason: REJECTED_QUARANTINE", () => {
      const rejectedUnit = {
        ...baseUnit,
        status: 3,
      };

      const res = evaluateTiers({
        unitId: 10,
        totalUnitsOnChain: BigInt(10),
        unit: rejectedUnit,
        vendorAddress: PHARMACY_ADDR,
        audience: "pos",
      });

      expect(res.authentic).toBe(false);
      expect(res.tierFailed).toBe(4);
      expect(res.dispensable).toBe(false);
      expect(res.blockReason).toBe("REJECTED_QUARANTINE");
      expect(res.message).toContain("QUARANTINE ALERT");
      expect(res.message).toContain("QA auditor");
    });
  });

  describe("API Verification Gating (/api/pos/verify)", () => {
    it("returns canDispense, dispensable, and blockReason in payload", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unitId: 8,
          serial: SERIAL_8,
          vendorAddress: PHARMACY_ADDR,
          audience: "pos",
        }),
      });

      const res = await posVerifyHandler(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json).toHaveProperty("canDispense");
      expect(json.canDispense).toBe(true);
      expect(json).toHaveProperty("dispensable");
      expect(json.dispensable).toBe(true);
      expect(json.blockReason).toBeNull();
    });

    it("unit 9 (in transit) returns authentic: true, canDispense: false, blockReason: IN_TRANSIT_PENDING_ACCEPTANCE", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unitId: 9,
          serial: SERIAL_9,
          vendorAddress: PHARMACY_ADDR,
          audience: "pos",
        }),
      });

      const res = await posVerifyHandler(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.authentic).toBe(true);
      expect(json.canDispense).toBe(false);
      expect(json.dispensable).toBe(false);
      expect(json.blockReason).toBe("IN_TRANSIT_PENDING_ACCEPTANCE");
    });
  });

  describe("Anti-Probing Defense in /api/pos/sell", () => {
    it("returns uniform 404 if serial is wrong before revealing unit status", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "Idempotency-Key": "test-idem-wrong-serial",
        },
        body: JSON.stringify({
          unitId: 9, // In-transit unit
          serial: "WRONG_SERIAL_TEST_ATTACK",
          vendorAddress: PHARMACY_ADDR,
        }),
      });

      const res = await posSellHandler(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error).toBe("UNIT_NOT_FOUND");
    });

    it("returns 403 if vendor is not authorized custody holder or receiver", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "Idempotency-Key": "test-idem-unauth-vendor",
        },
        body: JSON.stringify({
          unitId: 9,
          serial: SERIAL_9,
          vendorAddress: UNRELATED_VENDOR,
        }),
      });

      const res = await posSellHandler(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(["UNAUTHORIZED_VENDOR", "UNAUTHORIZED_TENANT_VENDOR"]).toContain(json.error);
    });

    it("authorized caller probing in-transit unit 9 receives HTTP 400 with IN_TRANSIT_PENDING_ACCEPTANCE and retryable: false", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "Idempotency-Key": "test-idem-transit-probe",
        },
        body: JSON.stringify({
          unitId: 9,
          serial: SERIAL_9,
          vendorAddress: PHARMACY_ADDR, // designated pendingReceiver
        }),
      });

      const res = await posSellHandler(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("IN_TRANSIT_PENDING_ACCEPTANCE");
      expect(json.retryable).toBe(false);
    });

    it("authorized caller probing rejected unit 10 receives HTTP 400 with REJECTED_QUARANTINE and retryable: false", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant-Key": TEST_API_KEY,
          "Idempotency-Key": "test-idem-rejected-probe",
        },
        body: JSON.stringify({
          unitId: 10,
          serial: SERIAL_10,
          vendorAddress: PHARMACY_ADDR,
        }),
      });

      const res = await posSellHandler(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("REJECTED_QUARANTINE");
      expect(json.retryable).toBe(false);
      expect(json.message).toContain("quarantine");
    });

    it("verifies newly created unit > 10 with bare hash when correct serial is provided", () => {
      const serial11 = "VITAMIND120TABLETS99";
      const hash11 = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(serial11)));
      const result = evaluateTiers({
        unitId: 11,
        totalUnitsOnChain: BigInt(20),
        serial: serial11,
        audience: "pos",
        vendorAddress: MFR_ADDR,
        unit: {
          parentId: "0",
          rootId: "11",
          level: 0,
          manufacturer: MFR_ADDR,
          currentOwner: MFR_ADDR,
          pendingReceiver: ethers.ZeroAddress,
          status: 0,
          quantity: "120",
          metadata: "Vitamin D 1000IU",
          serialHash: hash11,
        },
      });
      expect(result.authentic).toBe(true);
      expect(result.dispensable).toBe(true);
      expect(result.tierFailed).toBeNull();
    });

    it("rejects newly created unit > 10 when serial is wrong or missing", () => {
      const serial11 = "VITAMIND120TABLETS99";
      const hash11 = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(serial11)));
      const result = evaluateTiers({
        unitId: 11,
        totalUnitsOnChain: BigInt(20),
        serial: "WRONG_SERIAL_12345",
        audience: "pos",
        vendorAddress: MFR_ADDR,
        unit: {
          parentId: "0",
          rootId: "11",
          level: 0,
          manufacturer: MFR_ADDR,
          currentOwner: MFR_ADDR,
          pendingReceiver: ethers.ZeroAddress,
          status: 0,
          quantity: "120",
          metadata: "Vitamin D 1000IU",
          serialHash: hash11,
        },
      });
      expect(result.authentic).toBe(false);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });
  });
});
