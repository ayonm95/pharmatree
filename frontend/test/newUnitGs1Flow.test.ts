import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { ethers } from "ethers";

import { POST as issueSealPost } from "@/app/api/units/issue-seal/route";
import { POST as posVerifyPost } from "@/app/api/pos/verify/route";
import Gs1DigitalLinkResolverPage from "@/app/01/[gtin]/10/[lot]/21/[serial]/page";

import {
  computeSerialHash,
  normalizeSerial,
  generateClientSerial,
  CROCKFORD_ALPHABET,
} from "@/lib/domainSeparation";
import { buildGs1DigitalLink, parseGs1DigitalLink } from "@/lib/gs1";
import {
  saveKnownSerial,
  getKnownSerial,
  getKnownUnitData,
  getAllKnownSerials,
} from "@/lib/clientUnits";
import {
  PHARMA_TREE_ABI,
  getLegacyBareHashMaxUnitId,
  LEGACY_BARE_HASH_MAX_UNIT_ID,
} from "@/lib/pharmaTree";
import {
  getSavedRecipients,
  saveRecipient,
  removeSavedRecipient,
  mergeRecipientsWithHistory,
} from "@/lib/recipientBook";
import { evaluateTiers, EvaluateTiersInput } from "@/lib/tierEvaluator";
import { setMockNeonPool, resetInMemorySeals } from "@/lib/db";
import {
  registerTenantInMemory,
  hashApiKey,
  resetTenantQuotaMemory,
} from "@/lib/tenantAuth";
import { resetRateLimitStore } from "@/lib/rateLimit";

// Mock next/navigation redirect and notFound for GS1 Resolver Route
const mockRedirect = vi.fn((url: string) => {
  const err = new Error(`NEXT_REDIRECT;replace;${url};307;`);
  (err as any).digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});

const mockNotFound = vi.fn(() => {
  const err = new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  (err as any).digest = "NEXT_HTTP_ERROR_FALLBACK;404";
  throw err;
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
  notFound: () => mockNotFound(),
}));

// Test parameters
const CONTRACT_ADDRESS = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
const CHAIN_ID = 11155111;

const TEST_GTIN = "00300123456785";
const TEST_LOT = "BATCH-2026-X15";
const TEST_SERIAL = "CD360DWJZHAXPCNRDVF7";
const TEST_PT1_HASH = computeSerialHash(TEST_GTIN, TEST_LOT, TEST_SERIAL);

const TEST_SERIAL_16 = "SN2026XYZ9988776655A";
const TEST_PT1_HASH_16 = computeSerialHash(TEST_GTIN, TEST_LOT, TEST_SERIAL_16);

const mfrWallet = ethers.Wallet.createRandom();
const ownerWallet = ethers.Wallet.createRandom();

const TEST_TENANT_KEY = "test-tenant-gs1-flow-key";
const TEST_TENANT_ID = "tenant-gs1-flow";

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

// Mock database projection fallback for GS1 resolver
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getUnitsPaginated: vi.fn(async () => ({
      units: [
        {
          unitId: "15",
          gtin: TEST_GTIN,
          lot: TEST_LOT,
          serial: TEST_SERIAL,
          metadata: "Amoxicillin 500mg, 30 capsules",
          currentOwner: ownerWallet.address,
          status: 0,
          level: 4,
          quantity: "1",
        },
      ],
      nextCursor: null,
      total: 1,
    })),
  };
});

describe("Step 2: New-Unit Verification End-to-End & GS1 Digital Link Flow", () => {
  const origEnv = process.env.NODE_ENV;
  const origLegacyMax = process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID;

  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = CONTRACT_ADDRESS;
    process.env.NEXT_PUBLIC_CHAIN_ID = String(CHAIN_ID);
    delete process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID;
    delete process.env.LEGACY_BARE_HASH_MAX_UNIT_ID;

    setMockNeonPool(null);
    resetInMemorySeals();
    resetTenantQuotaMemory();
    resetRateLimitStore();

    registerTenantInMemory({
      id: TEST_TENANT_ID,
      name: "GS1 Flow Tenant",
      apiKeyHash: hashApiKey(TEST_TENANT_KEY),
      tier: "enterprise",
      dailyQuota: 500,
      allowedVendors: ["*"],
      status: "active",
    });

    // Mock unit #15 and unit #16 on-chain (post-legacy modern units with PT1 domain hash)
    mockUnitsOnChain = {
      "15": {
        unitId: 15,
        serialHash: TEST_PT1_HASH,
        status: 0, // Active
        level: 4, // IndividualItem
        quantity: 1,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        metadata: "Amoxicillin 500mg, 30 capsules",
      },
      "16": {
        unitId: 16,
        serialHash: TEST_PT1_HASH_16,
        status: 0, // Active
        level: 4, // IndividualItem
        quantity: 1,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        metadata: "Amoxicillin 500mg, Batch 16",
      },
    };

    mockUnitCounterFn = () => Promise.resolve(BigInt(16));
    mockRecalledRootsFn = () => Promise.resolve(false);
    mockUnitBySerialHashFn = (hash: string) => {
      if (hash && hash.toLowerCase() === TEST_PT1_HASH.toLowerCase()) {
        return Promise.resolve(BigInt(15));
      }
      if (hash && hash.toLowerCase() === TEST_PT1_HASH_16.toLowerCase()) {
        return Promise.resolve(BigInt(16));
      }
      return Promise.resolve(BigInt(0));
    };
    mockGetUnitDetailsFn = (unitId: number | bigint | string) => {
      const u = mockUnitsOnChain[String(unitId)];
      if (!u) throw new Error("UNIT_NOT_FOUND");
      return Promise.resolve({
        parentId: BigInt(0),
        rootId: BigInt(u.unitId),
        level: u.level,
        manufacturer: u.manufacturer,
        currentOwner: u.currentOwner,
        pendingReceiver: ethers.ZeroAddress,
        status: u.status,
        quantity: BigInt(u.quantity),
        metadata: u.metadata,
        serialHash: u.serialHash,
        expiry: BigInt(Math.floor(Date.now() / 1000) + 86400 * 365),
      });
    };
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
    if (origLegacyMax !== undefined) {
      process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID = origLegacyMax;
    } else {
      delete process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID;
    }
    vi.clearAllMocks();
  });

  // --------------------------------------------------------------------------
  // 1. Minting & PT1 serial hash calculation
  // --------------------------------------------------------------------------
  it("1. should compute valid PT1 domain-separated hash and persist GTIN & Lot in client storage", () => {
    // Normalization check
    expect(normalizeSerial(" cd360-dwjzhaxpcnrdvf7 ")).toBe(TEST_SERIAL);

    // A. PT1 domain hash calculation
    const computedHash = computeSerialHash(TEST_GTIN, TEST_LOT, TEST_SERIAL);
    expect(computedHash).toBe(TEST_PT1_HASH);
    expect(computedHash).toMatch(/^0x[0-9a-f]{64}$/i);

    // Assert Crockford serial generation entropy
    const clientSerial = generateClientSerial(20);
    expect(clientSerial).toHaveLength(20);
    for (const char of clientSerial) {
      expect(CROCKFORD_ALPHABET).toContain(char);
    }

    // B. Save known serial with GTIN and lot in mocked localStorage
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
      saveKnownSerial(15, TEST_SERIAL, "Amoxicillin 500mg", computedHash, TEST_GTIN, TEST_LOT);

      expect(getKnownSerial(15)).toBe(TEST_SERIAL);
      const knownData = getKnownUnitData(15);
      expect(knownData).not.toBeNull();
      expect(knownData?.unitId).toBe("15");
      expect(knownData?.serial).toBe(TEST_SERIAL);
      expect(knownData?.gtin).toBe(TEST_GTIN);
      expect(knownData?.lot).toBe(TEST_LOT);
    } finally {
      (globalThis as any).window = origWindow;
    }
  });

  // --------------------------------------------------------------------------
  // 2. Issue-seal with PT1 validation
  // --------------------------------------------------------------------------
  it("2. should issue durable seal and validate PT1 hash matching on-chain unit #15", async () => {
    const nonce = ethers.hexlify(ethers.randomBytes(32));
    const deadline = Math.floor(Date.now() / 1000) + 300;

    const domain = {
      name: "PharmaTree",
      version: "2",
      chainId: CHAIN_ID,
      verifyingContract: CONTRACT_ADDRESS,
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
      unitId: BigInt(15),
      serialHash: TEST_PT1_HASH,
      nonce,
      deadline,
    };

    const signature = await mfrWallet.signTypedData(domain, types, value);

    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: "15",
        serialHash: TEST_PT1_HASH,
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: TEST_SERIAL,
        chainId: CHAIN_ID,
        contractAddress: CONTRACT_ADDRESS,
        callerAddress: mfrWallet.address,
        signature,
        nonce,
        deadline,
      }),
    });

    const res = await issueSealPost(req);
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.unitId).toBe("15");
    expect(data.secret).toBeDefined();
    expect(data.verifier).toBeUndefined(); // Verifier is stored securely server-side only
  });

  it("3. should reject issue-seal with PT1_HASH_MISMATCH if serial does not match serialHash", async () => {
    const nonce = ethers.hexlify(ethers.randomBytes(32));
    const deadline = Math.floor(Date.now() / 1000) + 300;

    const domain = {
      name: "PharmaTree",
      version: "2",
      chainId: CHAIN_ID,
      verifyingContract: CONTRACT_ADDRESS,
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
      unitId: BigInt(15),
      serialHash: TEST_PT1_HASH,
      nonce,
      deadline,
    };
    const signature = await mfrWallet.signTypedData(domain, types, value);

    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: "15",
        serialHash: TEST_PT1_HASH,
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: "WRONG_SERIAL_12345", // Deliberate mismatch
        chainId: CHAIN_ID,
        contractAddress: CONTRACT_ADDRESS,
        callerAddress: mfrWallet.address,
        signature,
        nonce,
        deadline,
      }),
    });

    const res = await issueSealPost(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.success).toBe(false);
    expect(data.error).toBe("PT1_HASH_MISMATCH");
  });

  it("4. should derive normalizedRequestedHash when serialHash is omitted but GTIN, lot, and serial are provided", async () => {
    const nonce = ethers.hexlify(ethers.randomBytes(32));
    const deadline = Math.floor(Date.now() / 1000) + 300;

    const domain = {
      name: "PharmaTree",
      version: "2",
      chainId: CHAIN_ID,
      verifyingContract: CONTRACT_ADDRESS,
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
      unitId: BigInt(16),
      serialHash: TEST_PT1_HASH_16,
      nonce,
      deadline,
    };
    const signature = await mfrWallet.signTypedData(domain, types, value);

    const req = new NextRequest("http://localhost:3000/api/units/issue-seal", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: "16",
        // serialHash intentionally omitted
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: TEST_SERIAL_16,
        chainId: CHAIN_ID,
        contractAddress: CONTRACT_ADDRESS,
        callerAddress: mfrWallet.address,
        signature,
        nonce,
        deadline,
      }),
    });

    const res = await issueSealPost(req);
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.unitId).toBe("16");
  });

  // --------------------------------------------------------------------------
  // 3. GS1 Digital Link generation
  // --------------------------------------------------------------------------
  it("5. should generate canonical GS1 Digital Link URL conforming to GS1 standard", () => {
    const gs1Url = buildGs1DigitalLink({
      gtin: TEST_GTIN,
      lot: TEST_LOT,
      serial: TEST_SERIAL,
      baseUrl: "https://pharmatree.vercel.app",
    });

    expect(gs1Url).toBe(
      `https://pharmatree.vercel.app/01/${TEST_GTIN}/10/${encodeURIComponent(TEST_LOT)}/21/${encodeURIComponent(TEST_SERIAL)}`
    );
    expect(gs1Url).not.toContain("?unitId=");
    expect(gs1Url).not.toContain("?id=");

    const parsed = parseGs1DigitalLink(gs1Url);
    expect(parsed).not.toBeNull();
    expect(parsed?.gtin).toBe(TEST_GTIN);
    expect(parsed?.lot).toBe(TEST_LOT);
    expect(parsed?.serial).toBe(TEST_SERIAL);
  });

  // --------------------------------------------------------------------------
  // 4. GS1 Resolver routing (/01/[gtin]/10/[lot]/21/[serial])
  // --------------------------------------------------------------------------
  it("6. should resolve unit #15 via DB projection or on-chain and redirect to /verify with GS1 params", async () => {
    try {
      await Gs1DigitalLinkResolverPage({
        params: Promise.resolve({
          gtin: TEST_GTIN,
          lot: TEST_LOT,
          serial: TEST_SERIAL,
        }),
        searchParams: Promise.resolve({}),
      });
      expect.fail("Expected Gs1DigitalLinkResolverPage to trigger NEXT_REDIRECT");
    } catch {
      expect(mockRedirect).toHaveBeenCalled();
      const redirectedUrl = mockRedirect.mock.calls[0][0];
      expect(redirectedUrl).toContain(`/verify?unitId=15`);
      expect(redirectedUrl).toContain(`serial=${encodeURIComponent(TEST_SERIAL)}`);
      expect(redirectedUrl).toContain(`gtin=${encodeURIComponent(TEST_GTIN)}`);
      expect(redirectedUrl).toContain(`lot=${encodeURIComponent(TEST_LOT)}`);
    }
  });

  // --------------------------------------------------------------------------
  // 5. POS API verification (/api/pos/verify)
  // --------------------------------------------------------------------------
  it("7. should return authentic: true on /api/pos/verify for unit #15 with GS1 parameters", async () => {
    const req = new NextRequest("http://localhost:3000/api/pos/verify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: 15,
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: TEST_SERIAL,
        audience: "pos",
      }),
    });

    const res = await posVerifyPost(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.authentic).toBe(true);
    expect(data.packagingSerialVerified).toBe(true);
    expect(String(data.unit?.id)).toBe("15");
  });

  it("8. should resolve unit #15 on /api/pos/verify by GS1 hash even without unitId", async () => {
    const req = new NextRequest("http://localhost:3000/api/pos/verify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        serial: TEST_SERIAL,
        audience: "pos",
      }),
    });

    const res = await posVerifyPost(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.authentic).toBe(true);
    expect(String(data.unit?.id)).toBe("15");
  });

  it("9. should strictly reject unit #15 on /api/pos/verify when verified with bare hash or without GTIN/lot", async () => {
    const req = new NextRequest("http://localhost:3000/api/pos/verify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Key": TEST_TENANT_KEY,
      },
      body: JSON.stringify({
        unitId: 15,
        serial: TEST_SERIAL, // Missing gtin and lot -> computedSerialHash evaluates to bare hash
        audience: "pos",
      }),
    });

    const res = await posVerifyPost(req);
    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.authentic).toBe(false);
    expect(data.reason).toBe("UNIT_NOT_FOUND");
  });

  // --------------------------------------------------------------------------
  // 6. Consumer verification & honest headline assertions
  // --------------------------------------------------------------------------
  it("10. should assert honest headline: 'Verified Authentic' when GS1 parameters match unit #15", () => {
    const evaluationInput: EvaluateTiersInput = {
      unitId: 15,
      totalUnitsOnChain: BigInt(15),
      gtin: TEST_GTIN,
      lot: TEST_LOT,
      serial: TEST_SERIAL,
      audience: "consumer",
      unit: {
        parentId: "0",
        rootId: "15",
        level: 4,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        pendingReceiver: ethers.ZeroAddress,
        status: 0,
        quantity: "1",
        metadata: "Amoxicillin 500mg, 30 capsules",
        serialHash: TEST_PT1_HASH,
        expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
      },
    };

    const res = evaluateTiers(evaluationInput);
    expect(res.authentic).toBe(true);
    expect(res.packagingSerialVerified).toBe(true);

    // Verify headline decision rule
    const headline = res.packagingSerialVerified
      ? "Verified Authentic Pharmaceutical - In Stock"
      : "Provenance Shown — Packaging Not Verified";
    const variant = res.packagingSerialVerified ? "success" : "warning";

    expect(headline).toBe("Verified Authentic Pharmaceutical - In Stock");
    expect(variant).toBe("success");
  });

  it("11. should assert honest headline: 'Provenance Shown — Packaging Not Verified' when serial is omitted in inspection mode", () => {
    const evaluationInput: EvaluateTiersInput = {
      unitId: 15,
      totalUnitsOnChain: BigInt(15),
      gtin: TEST_GTIN,
      lot: TEST_LOT,
      serial: "", // Omitted serial
      audience: "consumer",
      unit: {
        parentId: "0",
        rootId: "15",
        level: 4,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        pendingReceiver: ethers.ZeroAddress,
        status: 0,
        quantity: "1",
        metadata: "Amoxicillin 500mg, 30 capsules",
        serialHash: TEST_PT1_HASH,
        expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
      },
    };

    const res = evaluateTiers(evaluationInput);
    expect(res.authentic).toBe(true);
    expect(res.packagingSerialVerified).toBe(false);

    // Verify headline decision rule: NEVER show false green when serial unverified
    const headline = res.packagingSerialVerified
      ? "Verified Authentic Pharmaceutical - In Stock"
      : "Provenance Shown — Packaging Not Verified";
    const variant = res.packagingSerialVerified ? "success" : "warning";

    expect(headline).toBe("Provenance Shown — Packaging Not Verified");
    expect(variant).toBe("warning");
  });

  it("12. should reject forged serial on unit #15 as UNIT_NOT_FOUND counterfeit alert", () => {
    const evaluationInput: EvaluateTiersInput = {
      unitId: 15,
      totalUnitsOnChain: BigInt(15),
      gtin: TEST_GTIN,
      lot: TEST_LOT,
      serial: "FORGED_SERIAL_X999",
      audience: "consumer",
      unit: {
        parentId: "0",
        rootId: "15",
        level: 4,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        pendingReceiver: ethers.ZeroAddress,
        status: 0,
        quantity: "1",
        metadata: "Amoxicillin 500mg, 30 capsules",
        serialHash: TEST_PT1_HASH,
        expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
      },
    };

    const res = evaluateTiers(evaluationInput);
    expect(res.authentic).toBe(false);
    expect(res.blockReason).toBe("UNIT_NOT_FOUND");
  });

  // --------------------------------------------------------------------------
  // 7. Dynamic Cutoff Configuration Test
  // --------------------------------------------------------------------------
  it("13. should enforce server-only legacy cutoff and reject bare hash for unit #15 even if override is attempted", () => {
    // Default fallback from server manifest
    expect(getLegacyBareHashMaxUnitId()).toBe(14);
    expect(LEGACY_BARE_HASH_MAX_UNIT_ID).toBe(14);

    // Dynamic override attempt via NEXT_PUBLIC_ env var must have ZERO effect
    process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID = "20";
    expect(getLegacyBareHashMaxUnitId()).toBe(14);

    // Bare hash unit #15 remains strictly rejected under server-only hardening
    const evaluationInput: EvaluateTiersInput = {
      unitId: 15,
      totalUnitsOnChain: BigInt(20),
      serial: "BARE_SERIAL_15",
      legacyBareHashMaxUnitId: 20,
      unit: {
        parentId: "0",
        rootId: "15",
        level: 4,
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        pendingReceiver: ethers.ZeroAddress,
        status: 0,
        quantity: "1",
        metadata: "Amoxicillin 500mg",
        serialHash: ethers.keccak256(ethers.toUtf8Bytes("BARE_SERIAL_15")),
      },
    };

    const res = evaluateTiers(evaluationInput);
    expect(res.authentic).toBe(false);
    expect(res.packagingSerialVerified).toBe(false);
  });

  // --------------------------------------------------------------------------
  // 8. POS, Verify & Partial-Transfer PT1 Serial Propagation Regression
  // --------------------------------------------------------------------------
  it("14. should expose initiatePartialTransferWithSerialHash (0x10c5ed40) in PHARMA_TREE_ABI", () => {
    const iface = new ethers.Interface(PHARMA_TREE_ABI);
    const fn = iface.getFunction("initiatePartialTransferWithSerialHash");
    expect(fn).not.toBeNull();
    expect(fn?.selector).toBe("0x10c5ed40");
  });

  it("15. should resolve bare packaging serial matches locally with GTIN and lot", () => {
    const storage: Record<string, string> = {};
    const mockLocalStorage = {
      getItem: (k: string) => storage[k] || null,
      setItem: (k: string, v: string) => { storage[k] = v; },
      removeItem: (k: string) => { delete storage[k]; },
      clear: () => { Object.keys(storage).forEach((k) => delete storage[k]); },
    };
    const origWindow = globalThis.window;
    const origStorage = (globalThis as any).localStorage;
    (globalThis as any).window = { localStorage: mockLocalStorage };
    (globalThis as any).localStorage = mockLocalStorage;

    try {
      saveKnownSerial(16, TEST_SERIAL_16, "Amoxicillin 500mg", TEST_PT1_HASH_16, TEST_GTIN, TEST_LOT);
      const matched = Object.values(getAllKnownSerials()).find(
        (entry) => normalizeSerial(entry.serial) === normalizeSerial(` ${TEST_SERIAL_16.toLowerCase()} `)
      );
      expect(matched?.unitId).toBe("16");
      expect(matched?.gtin).toBe(TEST_GTIN);
      expect(matched?.lot).toBe(TEST_LOT);
    } finally {
      (globalThis as any).window = origWindow;
      (globalThis as any).localStorage = origStorage;
    }
  });

  it("16. should verify post-legacy PT1 child #16 at POS only when GTIN and lot are supplied", async () => {
    const missingReq = new NextRequest("http://localhost:3000/api/pos/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
      body: JSON.stringify({
        unitId: 16,
        serial: TEST_SERIAL_16,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      }),
    });
    const missingRes = await posVerifyPost(missingReq);
    expect(missingRes.status).toBe(404);

    const validReq = new NextRequest("http://localhost:3000/api/pos/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Tenant-Key": TEST_TENANT_KEY },
      body: JSON.stringify({
        unitId: 16,
        serial: TEST_SERIAL_16,
        gtin: TEST_GTIN,
        lot: TEST_LOT,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      }),
    });
    const validRes = await posVerifyPost(validReq);
    const validData = await validRes.json();
    expect(validRes.status).toBe(200);
    expect(validData.authentic).toBe(true);
    expect(validData.dispensable).toBe(true);
    expect(validData.packagingSerialVerified).toBe(true);
  });

  it("17. should propagate GTIN, lot, and PT1 child hashing across pos, verify, and wallet actions", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const posText = fs.readFileSync(path.join(repoRoot, "frontend/src/app/pos/page.tsx"), "utf-8");
    const verifyText = fs.readFileSync(path.join(repoRoot, "frontend/src/app/verify/page.tsx"), "utf-8");
    const actionsText = fs.readFileSync(path.join(repoRoot, "frontend/src/hooks/useWalletActions.ts"), "utf-8");

    expect(posText).toContain("getKnownUnitData(numId)");
    expect(posText).toContain("gtin: gtinToSend");
    expect(posText).toContain("lot: lotToSend");
    expect(posText).toContain("gtin: pinGtin");
    expect(posText).toContain("lot: pinLot");
    expect(posText).toContain("signForwardRequestForSale");

    expect(verifyText).toContain("getKnownUnitData(activeUnitId)");
    expect(verifyText).toContain("gtin: effectiveGtin || undefined");
    expect(verifyText).toContain("lot: effectiveLot || undefined");
    expect(verifyText).toContain("gtin: gtinParam");

    expect(actionsText).toContain("initiatePartialTransferWithSerialHash");
    expect(actionsText).toContain("buildChildPt1Identity");
    expect(actionsText).toContain("computeSerialHash(effectiveGtin, effectiveLot, childSerial)");
  });

  it("18. recipientBook deduplicates addresses case-insensitively and sorts by frequency and recency", () => {
    const storage: Record<string, string> = {};
    const mockLocalStorage = {
      getItem: (k: string) => storage[k] || null,
      setItem: (k: string, v: string) => { storage[k] = v; },
      removeItem: (k: string) => { delete storage[k]; },
      clear: () => { Object.keys(storage).forEach((k) => delete storage[k]); },
    };
    const origWindow = globalThis.window;
    const origStorage = (globalThis as any).localStorage;
    (globalThis as any).window = { localStorage: mockLocalStorage };
    (globalThis as any).localStorage = mockLocalStorage;

    try {
      const pharmacyAddr = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";
      const distributorAddr = "0x1589df48e9F04926E260Bf813c42dFb4a71893A3";

      saveRecipient(pharmacyAddr.toLowerCase(), "Main Pharmacy", 1_700_000_000_000);
      saveRecipient(distributorAddr, "Regional Hub", 1_700_000_100_000);
      saveRecipient(pharmacyAddr.toUpperCase().replace("0X", "0x"), undefined, 1_700_000_200_000);
      saveRecipient("not-an-address");

      const list = getSavedRecipients();
      expect(list).toHaveLength(2);
      expect(list[0].address).toBe(pharmacyAddr);
      expect(list[0].label).toBe("Main Pharmacy");
      expect(list[0].transferCount).toBe(2);
      expect(list[0].lastTransferredAt).toBe(1_700_000_200_000);
      expect(list[1].address).toBe(distributorAddr);
      expect(list[1].transferCount).toBe(1);

      const afterRemove = removeSavedRecipient(distributorAddr.toLowerCase());
      expect(afterRemove).toHaveLength(1);
    } finally {
      (globalThis as any).window = origWindow;
      (globalThis as any).localStorage = origStorage;
    }
  });

  it("19. mergeRecipientsWithHistory excludes self, deduplicates handshakes, and ranks combined recipients", () => {
    const selfAddr = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
    const partnerA = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";
    const partnerB = "0x1589df48e9F04926E260Bf813c42dFb4a71893A3";

    const merged = mergeRecipientsWithHistory({
      account: selfAddr,
      saved: [
        { address: selfAddr, transferCount: 5, lastTransferredAt: 9999999999999 },
        { address: partnerB, label: "Hub B", transferCount: 1, lastTransferredAt: 1_700_000_050_000 },
      ],
      history: [
        // Completed handshake for unit #8 should count once, not twice
        { id: "8", type: "TransferInitiated", from: selfAddr, to: partnerA.toLowerCase(), txHash: "0xtx1", blockNumber: 1, timestamp: 1700000100 },
        { id: "8", type: "TransferCompleted", from: selfAddr, to: partnerA, txHash: "0xtx2", blockNumber: 2, timestamp: 1700000200 },
        { id: "9", type: "TransferInitiated", from: selfAddr, to: partnerA, txHash: "0xtx3", blockNumber: 3, timestamp: 1700000300 },
        // Transfer to self excluded
        { id: "10", type: "TransferInitiated", from: partnerA, to: selfAddr, txHash: "0xtx4", blockNumber: 4, timestamp: 1700000400 },
      ],
    });

    expect(merged.map((r) => r.address)).toEqual([partnerA, partnerB]);
    expect(merged[0].transferCount).toBe(2);
    expect(merged[0].lastTransferredAt).toBe(1_700_000_300_000);
    expect(merged[1].label).toBe("Hub B");
  });

  it("20. wires saved recipient picker into TransferActionForm/TransfersTab and manual serial fallback in pos/page.tsx", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const formText = fs.readFileSync(path.join(repoRoot, "frontend/src/components/wallet/tabs/TransferActionForm.tsx"), "utf-8");
    const tabText = fs.readFileSync(path.join(repoRoot, "frontend/src/components/wallet/tabs/TransfersTab.tsx"), "utf-8");
    const posText = fs.readFileSync(path.join(repoRoot, "frontend/src/app/pos/page.tsx"), "utf-8");

    expect(tabText).toContain("account={account}");
    expect(tabText).toContain("history={history}");
    expect(formText).toContain("mergeRecipientsWithHistory");
    expect(formText).toContain("saveRecipient");
    expect(formText).toContain('data-testid="recipient-chip"');

    expect(posText).toContain('currentVerification.blockReason === "UNVERIFIED_SERIAL"');
    expect(posText).toContain("Verify Packaging Serial");
    expect(posText).toContain("manualSerialInput");
  });
});
