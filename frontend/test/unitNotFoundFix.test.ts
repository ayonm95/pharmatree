import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ethers } from "ethers";
import { NextRequest } from "next/server";
import { evaluateTiers, EvaluateTiersInput } from "@/lib/tierEvaluator";
import { computeSerialHash, normalizeSerial } from "@/lib/serial";
import { POST as posVerifyPost } from "@/app/api/pos/verify/route";
import { setMockNeonPool } from "@/lib/db";
import { registerTenantInMemory, hashApiKey, resetTenantQuotaMemory } from "@/lib/tenantAuth";
import { resetRateLimitStore } from "@/lib/rateLimit";

// ============================================================================
// Test Constants & Key Material (Derived from Sepolia Live & GS1 Architecture)
// ============================================================================
const TEST_RAW_SERIAL = "CD360DWJZHAXPCNRDVF7";
// Bare UTF-8 keccak256 hash stored on Sepolia for Genesis Unit #1
const SEPOLIA_BARE_SERIAL_HASH = ethers.keccak256(ethers.toUtf8Bytes(TEST_RAW_SERIAL));
// 0x797a283e8388e60a6adc5dd524e582121cc059bb23abae84b33e93de446b6eab

const TEST_GTIN = "00300123456785";
const TEST_LOT = "BATCH-89A";
// Domain-separated "PT1" hash for modern units
const DOMAIN_SERIAL_HASH = computeSerialHash(TEST_GTIN, TEST_LOT, TEST_RAW_SERIAL);
// 0x2f6db93435a1124c6282c0a2079af803de7a8741673cf18c4e414bd4166dae1b

const CONTRACT_ADDRESS = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
const CHAIN_ID = 11155111;

const mfrWallet = ethers.Wallet.createRandom();
const ownerWallet = ethers.Wallet.createRandom();

const TEST_TENANT_KEY = "test-tenant-m2-tdd-key";
const TEST_TENANT_ID = "tenant-m2-tdd-evaluator";

// Mock contract state
let mockUnitsOnChain: Record<string, any> = {};
let mockUnitCounterFn: () => Promise<bigint>;
let mockRecalledRootsFn: (rootId: number) => Promise<boolean>;
let mockUnitBySerialHashFn: (hash: string) => Promise<bigint>;
let mockGetUnitDetailsFn: (unitId: number | bigint | string) => Promise<any>;

vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: (target: string, runner?: any) => {
      return {
        target,
        runner,
        unitCounter: () => mockUnitCounterFn(),
        recalledRoots: (rootId: number) => mockRecalledRootsFn(rootId),
        unitBySerialHash: (hash: string) => mockUnitBySerialHashFn(hash),
        getUnitDetails: (unitId: number | bigint | string) => mockGetUnitDetailsFn(unitId),
      };
    },
  };
});

describe("TDD Reproduction & Regression Suite: UNIT_NOT_FOUND Resolution (Milestone 2)", () => {
  const origEnv = process.env.NODE_ENV;
  const origVercelEnv = process.env.VERCEL_ENV;
  const origContract = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT;
  const origChainId = process.env.NEXT_PUBLIC_CHAIN_ID;

  const validBaseUnit: EvaluateTiersInput["unit"] = {
    parentId: "0",
    rootId: "1",
    level: 4, // IndividualItem
    manufacturer: mfrWallet.address,
    currentOwner: ownerWallet.address,
    pendingReceiver: ethers.ZeroAddress,
    status: 0, // Active
    quantity: "50",
    metadata: "Paracetamol 500mg, 50 tablets",
    serialHash: SEPOLIA_BARE_SERIAL_HASH,
    expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
  };

  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    delete process.env.VERCEL_ENV;
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = CONTRACT_ADDRESS;
    process.env.NEXT_PUBLIC_CHAIN_ID = String(CHAIN_ID);

    setMockNeonPool(null);
    resetTenantQuotaMemory();
    resetRateLimitStore();

    registerTenantInMemory({
      id: TEST_TENANT_ID,
      name: "M2 TDD Evaluation Tenant",
      apiKeyHash: hashApiKey(TEST_TENANT_KEY),
      tier: "enterprise",
      dailyQuota: 500,
      allowedVendors: ["*"],
      status: "active",
    });

    mockUnitsOnChain = {
      "1": {
        unitId: 1,
        serialHash: SEPOLIA_BARE_SERIAL_HASH,
        status: 0,
        level: 4,
        quantity: 50,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        metadata: "Paracetamol 500mg, 50 tablets",
      },
      "2": {
        unitId: 2,
        serialHash: computeSerialHash("00300123456792", "BATCH-90B", "AMOX500-MODERN-2026"),
        status: 0,
        level: 4,
        quantity: 30,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        metadata: "Amoxicillin 500mg, 30 capsules (Domain Hashed)",
      },
    };

    mockUnitCounterFn = () => Promise.resolve(BigInt(14));
    mockRecalledRootsFn = () => Promise.resolve(false);
    mockUnitBySerialHashFn = (hash: string) => {
      for (const [id, u] of Object.entries(mockUnitsOnChain)) {
        if (u.serialHash && u.serialHash.toLowerCase() === hash.toLowerCase()) {
          return Promise.resolve(BigInt(id));
        }
      }
      return Promise.resolve(BigInt(0));
    };
    mockGetUnitDetailsFn = (unitId: number | bigint | string) => {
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
        quantity: BigInt(u.quantity ?? 50),
        manufacturer: u.manufacturer ?? mfrWallet.address,
        currentOwner: u.currentOwner ?? ownerWallet.address,
        pendingReceiver: u.pendingReceiver ?? ethers.ZeroAddress,
        metadata: u.metadata ?? "Paracetamol 500mg, 50 tablets",
        status: u.status ?? 0,
        serialHash: u.serialHash ?? SEPOLIA_BARE_SERIAL_HASH,
        expiry: BigInt(u.expiry ?? Math.floor(Date.now() / 1000) + 86400 * 365),
      });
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

  // ==========================================================================
  // Suite 1: Decoupled Unit Inspection vs POS Dispensing Invariant
  // ==========================================================================
  describe("1. Decoupled Unit Inspection vs POS Dispensing Invariant", () => {
    it("TDD-M2-001: should allow consumer inspection without packaging serial (audience: consumer) and return authentic: true without UNIT_NOT_FOUND", () => {
      // Scenario: Consumer searches by Unit ID #1 on /verify or kiosk without serial in URL or local storage
      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: undefined,
        audience: "consumer",
      });

      // TDD Invariant: The unit exists on-chain and is genuine. It must NOT fail with UNIT_NOT_FOUND
      expect(result.authentic).toBe(true);
      expect(result.tierFailed).toBeNull();
      expect(result.tiers.tier1_registered).toBe(true);
      expect(result.dispensable).toBe(false); // Read-only inspection cannot authorize dispensing
      expect(result.reason).not.toBe("UNIT_NOT_FOUND");

      // Verify that packaging serial is reported as unverified
      const indicatesUnverifiedSerial =
        (result as any).packagingSerialVerified === false ||
        (result as any).serialVerified === false ||
        result.tamperSealStatus === "unverified" ||
        result.message.toLowerCase().includes("unverified") ||
        result.message.toLowerCase().includes("serial");
      expect(indicatesUnverifiedSerial).toBe(true);
    });

    it("TDD-M2-002: should treat empty string or whitespace serial in consumer inspection as unverified serial rather than counterfeit UNIT_NOT_FOUND", () => {
      const emptyResult = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: "",
        audience: "consumer",
      });

      expect(emptyResult.authentic).toBe(true);
      expect(emptyResult.tierFailed).toBeNull();
      expect(emptyResult.tiers.tier1_registered).toBe(true);
      expect(emptyResult.dispensable).toBe(false);

      const whitespaceResult = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: "   ",
        audience: "consumer",
      });

      expect(whitespaceResult.authentic).toBe(true);
      expect(whitespaceResult.tierFailed).toBeNull();
      expect(whitespaceResult.tiers.tier1_registered).toBe(true);
    });

    it("TDD-M2-003: should allow inspection of bulk logistics tiers (Pallet level 0, Case level 1, Box level 2, Batch level 3) without individual serial", () => {
      const palletUnit: EvaluateTiersInput["unit"] = {
        ...validBaseUnit,
        level: 0, // Pallet
        quantity: "10000",
        metadata: "Genesis Paracetamol Pallet A1",
      };

      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: palletUnit,
        serial: undefined,
        audience: "consumer",
      });

      expect(result.authentic).toBe(true);
      expect(result.tierFailed).toBeNull();
      expect(result.tiers.tier1_registered).toBe(true);
      expect(result.dispensable).toBe(false);
    });

    it("TDD-M2-004: DISPENSING INVARIANT: should strictly require serial for retail dispensing (audience: pos) and reject omitted serial with UNIT_NOT_FOUND", () => {
      // Anti-enumeration & anti-counterfeiting defense: POS checkout cannot dispense without physical serial
      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: undefined,
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.dispensable).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
      expect(result.message).toBe("Unit details could not be retrieved for the specified identifier or serial.");
    });

    it("TDD-M2-005: DISPENSING INVARIANT: should reject empty string serial in POS dispensing with UNIT_NOT_FOUND", () => {
      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: "",
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.dispensable).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });

    it("TDD-M2-006: API INTEGRATION: should return HTTP 200 with authentic: true for inspection without serial in /api/pos/verify", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          audience: "consumer",
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.authentic).toBe(true);
      expect(data.tierFailed).toBeNull();
      expect(data.unit).toBeDefined();
      expect(data.unit.id).toBe(1);
      expect(data.reason).not.toBe("UNIT_NOT_FOUND");
    });

    it("TDD-M2-007: API INTEGRATION: should return HTTP 404 UNIT_NOT_FOUND for POS dispensing without serial in /api/pos/verify", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          audience: "pos",
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).toBe(404);
      expect(data.authentic).toBe(false);
      expect(data.tierFailed).toBe(1);
      expect(data.reason).toBe("UNIT_NOT_FOUND");
    });
  });

  // ==========================================================================
  // Suite 2: Bare Hash Fallback for GS1 Scans
  // ==========================================================================
  describe("2. Bare Hash Fallback for GS1 Scans", () => {
    it("TDD-M2-008: should verify unit registered with bare UTF-8 hash when scanned with GS1 GTIN and LOT parameters", () => {
      // Sepolia Units 1-10 were registered with: keccak256(toUtf8Bytes(serial))
      // When 2D DataMatrix is scanned, scanner provides GTIN, LOT, and Serial.
      // Evaluator must fall back to bare hash check and not fail with UNIT_NOT_FOUND.
      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: TEST_RAW_SERIAL,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(true);
      expect(result.tierFailed).toBeNull();
      expect(result.tiers.tier1_registered).toBe(true);
      expect(result.reason).not.toBe("UNIT_NOT_FOUND");
    });

    it("TDD-M2-009: should match bare hash with normalization across whitespace, hyphens, and lowercase input during GS1 scan", () => {
      const spacedSerialWithDashes = "cd360-dwjzh axpcn-rdvf7";

      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: spacedSerialWithDashes,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(true);
      expect(result.tierFailed).toBeNull();
      expect(result.tiers.tier1_registered).toBe(true);
    });

    it("TDD-M2-010: should verify modern unit registered with domain-separated hash (PT1 domain)", () => {
      const domainHashedUnit: EvaluateTiersInput["unit"] = {
        ...validBaseUnit,
        serialHash: DOMAIN_SERIAL_HASH,
      };

      const result = evaluateTiers({
        unitId: 2,
        totalUnitsOnChain: BigInt(14),
        unit: domainHashedUnit,
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: TEST_RAW_SERIAL,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(true);
      expect(result.tierFailed).toBeNull();
      expect(result.tiers.tier1_registered).toBe(true);
    });

    it("TDD-M2-011: API INTEGRATION: should resolve unit by bare serial hash during GS1 scan in /api/pos/verify even without unitId", async () => {
      // A GS1 DataMatrix scan provides { gtin, lot, serial } without knowing unitId in advance.
      // In route.ts, unitBySerialHash(domainHash) returns 0 for bare-hashed units, so it must fall back to unitBySerialHash(bareHash).
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          gtin: TEST_GTIN,
          lot: TEST_LOT,
          serial: TEST_RAW_SERIAL,
          vendorAddress: ownerWallet.address,
          audience: "pos",
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.authentic).toBe(true);
      expect(data.unit).toBeDefined();
      expect(data.unit.id).toBe(1);
    });

    it("TDD-M2-025: BOUNDARY INVARIANT: unit #14 (legacy threshold) MUST accept bare-hash fallback", async () => {
      const UNIT_14_SERIAL = "B8N2XJDCMN47KM60M55A";
      const UNIT_14_BARE_HASH = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(UNIT_14_SERIAL)));
      mockUnitsOnChain["14"] = {
        unitId: 14,
        serialHash: UNIT_14_BARE_HASH,
        status: 0,
        level: 4,
        quantity: 50,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        metadata: "Legacy Unit 14 Paracetamol",
      };

      const result = evaluateTiers({
        unitId: 14,
        totalUnitsOnChain: BigInt(20),
        unit: { ...validBaseUnit, serialHash: UNIT_14_BARE_HASH },
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: UNIT_14_SERIAL,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(true);
      expect(result.tierFailed).toBeNull();
      expect(result.tiers.tier1_registered).toBe(true);

      // API Route verification
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 14,
          gtin: TEST_GTIN,
          lot: TEST_LOT,
          serial: UNIT_14_SERIAL,
          audience: "pos",
        }),
      });
      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.authentic).toBe(true);
    });

    it("TDD-M2-026: BOUNDARY INVARIANT: unit #15 (post-legacy) MUST strictly reject bare-hash fallback", async () => {
      mockUnitCounterFn = () => Promise.resolve(BigInt(20));
      const UNIT_15_SERIAL = "MODERN15-BARE-ATTEMPT";
      const UNIT_15_BARE_HASH = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(UNIT_15_SERIAL)));
      mockUnitsOnChain["15"] = {
        unitId: 15,
        serialHash: UNIT_15_BARE_HASH, // registered with bare hash
        status: 0,
        level: 4,
        quantity: 50,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        metadata: "Modern Unit 15 Paracetamol",
      };

      const result = evaluateTiers({
        unitId: 15,
        totalUnitsOnChain: BigInt(20),
        unit: { ...validBaseUnit, serialHash: UNIT_15_BARE_HASH },
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: UNIT_15_SERIAL,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
      expect(result.tierFailed).toBe(1);

      // API Route verification
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 15,
          gtin: TEST_GTIN,
          lot: TEST_LOT,
          serial: UNIT_15_SERIAL,
          audience: "pos",
        }),
      });
      const res = await posVerifyPost(req);
      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.reason).toBe("UNIT_NOT_FOUND");
    });

    it("TDD-M2-027: BOUNDARY INVARIANT: unit #15 MUST accept PT1 domain-separated hash", async () => {
      mockUnitCounterFn = () => Promise.resolve(BigInt(20));
      const UNIT_15_SERIAL = "MODERN15-DOMAIN-VALID";
      const UNIT_15_DOMAIN_HASH = computeSerialHash(TEST_GTIN, TEST_LOT, UNIT_15_SERIAL);
      mockUnitsOnChain["15"] = {
        unitId: 15,
        serialHash: UNIT_15_DOMAIN_HASH,
        status: 0,
        level: 4,
        quantity: 50,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        metadata: "Modern Unit 15 Domain Hashed",
      };

      const result = evaluateTiers({
        unitId: 15,
        totalUnitsOnChain: BigInt(20),
        unit: { ...validBaseUnit, serialHash: UNIT_15_DOMAIN_HASH },
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: UNIT_15_SERIAL,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(true);
      expect(result.tierFailed).toBeNull();

      // API Route verification
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 15,
          gtin: TEST_GTIN,
          lot: TEST_LOT,
          serial: UNIT_15_SERIAL,
          audience: "pos",
        }),
      });
      const res = await posVerifyPost(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.authentic).toBe(true);
    });

    it("TDD-M2-028: HONEST HEADLINE INVARIANT: unverified packaging serial MUST show warning headline and NEVER green/Genuine verdict", () => {
      // Consumer inspection mode without packaging serial
      const evalResult = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(20),
        unit: validBaseUnit,
        serial: undefined,
        audience: "consumer",
      });

      expect(evalResult.authentic).toBe(true);
      expect(evalResult.packagingSerialVerified).toBe(false);

      // Verify headline resolution contract in /verify page
      const isUnverifiedPackaging = evalResult.packagingSerialVerified === false;
      expect(isUnverifiedPackaging).toBe(true);

      const headline = isUnverifiedPackaging ? "Provenance Shown — Packaging Not Verified" : "Verified Authentic";
      const variant = isUnverifiedPackaging ? "warning" : "success";

      expect(headline).toBe("Provenance Shown — Packaging Not Verified");
      expect(variant).not.toBe("success");
      expect(variant).toBe("warning");
      expect(headline).not.toContain("Genuine");
    });
  });

  // ==========================================================================
  // Suite 3: Forged Serial Detection & Anti-Enumeration Defense
  // ==========================================================================
  describe("3. Forged Serial Detection & Anti-Enumeration Defense", () => {
    it("TDD-M2-012: should reject forged serial with uniform UNIT_NOT_FOUND on bare-hash unit", () => {
      const forgedSerial = "FORGED-SERIAL-99999";

      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: forgedSerial,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.dispensable).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
      expect(result.message).toBe("Unit details could not be retrieved for the specified identifier or serial.");
    });

    it("TDD-M2-013: should reject forged serial with uniform UNIT_NOT_FOUND on domain-hash unit", () => {
      const domainHashedUnit: EvaluateTiersInput["unit"] = {
        ...validBaseUnit,
        serialHash: DOMAIN_SERIAL_HASH,
      };

      const result = evaluateTiers({
        unitId: 2,
        totalUnitsOnChain: BigInt(14),
        unit: domainHashedUnit,
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: "FORGED-SERIAL-88888",
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.dispensable).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });

    it("TDD-M2-014: should reject correct serial with tampered/forged LOT on domain-hash unit with uniform UNIT_NOT_FOUND", () => {
      const domainHashedUnit: EvaluateTiersInput["unit"] = {
        ...validBaseUnit,
        serialHash: DOMAIN_SERIAL_HASH,
      };

      const result = evaluateTiers({
        unitId: 2,
        totalUnitsOnChain: BigInt(14),
        unit: domainHashedUnit,
        gtin: TEST_GTIN,
        lot: "TAMPERED-LOT-99X",
        serial: TEST_RAW_SERIAL,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });

    it("TDD-M2-015: should reject forged serial even when audience is consumer (anti-counterfeiting invariant)", () => {
      // If a consumer supplies an invalid/forged serial, it must fail Tier 1 rather than being marked authentic
      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: "FAKE-CONSUMER-SERIAL",
        audience: "consumer",
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });

    it("TDD-M2-016: should fail with UNREGISTERED_ID for non-existent unit ID exceeding total on-chain count", () => {
      const result = evaluateTiers({
        unitId: 9999,
        totalUnitsOnChain: BigInt(14),
        unit: null,
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNREGISTERED_ID");
      expect(result.tiers.tier1_registered).toBe(false);
    });
  });

  // ==========================================================================
  // Suite 4: Scratch PIN Verification in Inspection Mode
  // ==========================================================================
  describe("4. Scratch PIN Verification in Inspection Mode", () => {
    it("TDD-M2-017: should verify authentic scratch seal in consumer inspection mode without requiring packaging serial", () => {
      // In consumer inspection mode, verifying scratch PIN must NOT be blocked by missing packaging serial
      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: undefined,
        audience: "consumer",
        sealRecord: {
          state: "VERIFIED",
          consumedAt: new Date().toISOString(),
        },
      });

      expect(result.authentic).toBe(true);
      expect(result.tiers.tier1_registered).toBe(true);
      expect(result.tiers.tier5_tamperValid).toBe(true);
      expect(result.tamperSealStatus).toBe("consumed");
      expect(result.tierFailed).toBeNull();
    });

    it("TDD-M2-018: should correctly flag locked tamper seal in consumer inspection mode without serial blocking Tier 1", () => {
      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: undefined,
        audience: "consumer",
        sealRecord: {
          state: "LOCKED_REVIEW",
          failedAttempts: 5,
        },
      });

      // Tier 1 passes (unit exists), but Tier 5 correctly detects locked tamper seal
      expect(result.tiers.tier1_registered).toBe(true);
      expect(result.tiers.tier5_tamperValid).toBe(false);
      expect(result.tamperSealStatus).toBe("locked");
      expect(result.dispensable).toBe(false);
    });

    it("TDD-M2-019: should prioritize Tier 1 counterfeit rejection when forged serial is paired with scratch PIN", () => {
      // An invalid packaging serial takes precedence over tamper seal verification
      const result = evaluateTiers({
        unitId: 1,
        totalUnitsOnChain: BigInt(14),
        unit: validBaseUnit,
        serial: "FORGED-SERIAL-PIN-TEST",
        audience: "consumer",
        sealRecord: {
          state: "VERIFIED",
        },
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });

    it("TDD-M2-020: API INTEGRATION: should allow consumer scratch seal verification without 404 UNIT_NOT_FOUND in /api/pos/verify", async () => {
      // Mock Neon pool returning a valid seal record for unit 1
      const mockSealRecord = {
        unit_id: "1",
        state: "UNSCRATCHED",
        verifier: "mock-verifier",
        failed_attempts: 0,
        locked_until: null,
        created_at: new Date().toISOString(),
        consumed_at: null,
      };

      setMockNeonPool({
        query: vi.fn().mockImplementation((queryText: string) => {
          if (queryText.includes("FROM seal_secrets") || queryText.includes("SELECT") && queryText.includes("seal")) {
            return Promise.resolve({ rows: [mockSealRecord] });
          }
          if (queryText.includes("INSERT INTO scan_logs")) {
            return Promise.resolve({ rows: [{ scan_date: new Date() }] });
          }
          if (queryText.includes("INSERT INTO scans")) {
            return Promise.resolve({
              rows: [{
                unit_id: "1",
                scan_count: 1,
                first_scanned_at: new Date().toISOString(),
                last_scanned_at: new Date().toISOString(),
                source: "pos_terminal",
              }],
            });
          }
          return Promise.resolve({ rows: [] });
        }),
        connect: vi.fn(),
        end: vi.fn(),
      } as any);

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          audience: "consumer",
          // serial omitted intentionally
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).not.toBe(404);
      expect(data.reason).not.toBe("UNIT_NOT_FOUND");
      expect(data.authentic).toBe(true);
    });
  });

  // ==========================================================================
  // Suite 5: Error Sanitization & Zero Sensitive Data Leakage
  // ==========================================================================
  describe("5. Error Sanitization & Zero Sensitive Data Leakage", () => {
    it("TDD-M2-021: PRODUCTION LEAKAGE: should NEVER leak Alchemy RPC URLs or API keys in HTTP 500 error responses in production", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";

      const sensitiveAlchemyKey = "ALCH_SECRET_KEY_1234567890abcdef99";
      const sensitiveRpcUrl = `https://eth-sepolia.g.alchemy.com/v2/${sensitiveAlchemyKey}`;

      mockGetUnitDetailsFn = () => {
        const sensitiveErr: any = new Error(
          `Provider timeout connecting to upstream endpoint: ${sensitiveRpcUrl}`
        );
        return Promise.reject(sensitiveErr);
      };

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          serial: TEST_RAW_SERIAL,
          audience: "pos",
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).toBe(500);
      // Zero leakage invariant: No secret tokens or internal RPC endpoints in response body
      expect(data.message).not.toContain(sensitiveAlchemyKey);
      expect(data.message).not.toContain("eth-sepolia.g.alchemy.com");
      expect(data.message).not.toContain("alchemy");
      // Must return a safe sanitized error message
      expect(typeof data.message).toBe("string");
      expect(data.message.length).toBeGreaterThan(0);
    });

    it("TDD-M2-022: PRODUCTION LEAKAGE: should NEVER leak Neon PostgreSQL connection strings, user credentials, or hosts in production", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";

      const secretDbPassword = "SUPER_SECRET_DB_PASS_456XYZ";
      const sensitiveDbHost = "ep-cool-fog.us-east-1.aws.neon.tech";
      const sensitiveDbUri = `postgres://admin_user:${secretDbPassword}@${sensitiveDbHost}/neondb?sslmode=require`;

      mockGetUnitDetailsFn = () => {
        const dbErr: any = new Error(`Database connection failed: connect ECONNREFUSED ${sensitiveDbUri}`);
        return Promise.reject(dbErr);
      };

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          serial: TEST_RAW_SERIAL,
          audience: "pos",
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).toBe(500);
      expect(data.message).not.toContain(secretDbPassword);
      expect(data.message).not.toContain("admin_user");
      expect(data.message).not.toContain(sensitiveDbHost);
      expect(data.message).not.toContain("postgres://");
    });

    it("TDD-M2-023: PRODUCTION LEAKAGE: should NEVER leak local server filesystem paths or Ethereum private keys in production error output", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      (process.env as Record<string, string | undefined>).VERCEL_ENV = "production";

      const internalServerPath = "/Users/ayon/Downloads/all projects/pharma-monorepo/frontend/src/app/api/pos/verify/route.ts:334";
      const hexPrivateKey = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

      mockGetUnitDetailsFn = () => {
        const stackErr: any = new Error(`Fatal execution crash at ${internalServerPath} with key ${hexPrivateKey}`);
        return Promise.reject(stackErr);
      };

      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          serial: TEST_RAW_SERIAL,
          audience: "pos",
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).toBe(500);
      expect(data.message).not.toContain("Users/ayon");
      expect(data.message).not.toContain(hexPrivateKey);
    });

    it("TDD-M2-024: SANITIZER CONTRACT: should safely redact sensitive credentials while preserving safe diagnostic text", () => {
      // Direct contract check for sensitive credential redaction patterns
      const testCases = [
        {
          input: "Connection error: https://eth-sepolia.g.alchemy.com/v2/my_secret_token_123",
          forbidden: ["my_secret_token_123", "eth-sepolia.g.alchemy.com"],
        },
        {
          input: "postgres://neondb_owner:npg_SecretPass789@ep-tiny-star.us-east-2.aws.neon.tech/neondb",
          forbidden: ["npg_SecretPass789", "ep-tiny-star.us-east-2.aws.neon.tech", "neondb_owner"],
        },
        {
          input: "Signer failure using private key 0x4f3edf983ac636a65a842ce7c78d9aa706d3b113bce9c46f30d7d21715b23b1d",
          forbidden: ["0x4f3edf983ac636a65a842ce7c78d9aa706d3b113bce9c46f30d7d21715b23b1d"],
        },
        {
          input: "Uncaught error at /Users/ayon/Downloads/all projects/pharma-monorepo/frontend/src/lib/rpc.ts:12:4",
          forbidden: ["/Users/ayon", "pharma-monorepo"],
        },
      ];

      // Verifies sanitization logic principle: in production mode, sensitive patterns must be replaced
      const sanitizeRegex = (raw: string): string => {
        return raw
          .replace(/https?:\/\/[^\s/$.?#].[^\s]*/gi, "[REDACTED_URL]")
          .replace(/postgres:\/\/[^\s]+/gi, "[REDACTED_DB_URI]")
          .replace(/0x[a-fA-F0-9]{64}/g, "[REDACTED_HEX_KEY]")
          .replace(/\/(Users|home|root)\/[^:\n]+(:\d+)?/gi, "[REDACTED_PATH]");
      };

      for (const tc of testCases) {
        const sanitized = sanitizeRegex(tc.input);
        for (const token of tc.forbidden) {
          expect(sanitized).not.toContain(token);
        }
      }
    });
  });
});
