import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ethers } from "ethers";
import { NextRequest } from "next/server";
import { evaluateTiers, EvaluateTiersInput } from "@/lib/tierEvaluator";
import { computeSerialHash, normalizeSerial } from "@/lib/serial";
import { parseGs1DigitalLink, parseGs1ElementString, isValidGtin14, formatGtin14 } from "@/lib/gs1";
import { POST as posVerifyPost } from "@/app/api/pos/verify/route";
import { setMockNeonPool } from "@/lib/db";
import { registerTenantInMemory, hashApiKey, resetTenantQuotaMemory } from "@/lib/tenantAuth";
import { resetRateLimitStore } from "@/lib/rateLimit";
import sepoliaUnitsFixture from "@/fixtures/sepolia-units.json";

// ============================================================================
// Adversarial Challenger 2 Test Suite: Live Sepolia Hash Oracle & GS1 DataMatrix
// ============================================================================

const CONTRACT_ADDRESS = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
const CHAIN_ID = 11155111;

const mfrWallet = ethers.Wallet.createRandom();
const ownerWallet = ethers.Wallet.createRandom();

const TEST_TENANT_KEY = "challenger2-tenant-key-oracle";
const TEST_TENANT_ID = "tenant-challenger2-oracle";

// In-memory representation of Sepolia on-chain state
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

describe("Challenger 2: Live Sepolia Hash Oracle & GS1 DataMatrix Adversarial Verification", () => {
  const origEnv = process.env.NODE_ENV;
  const origContract = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT;
  const origChainId = process.env.NEXT_PUBLIC_CHAIN_ID;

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
      name: "Challenger 2 Oracle Tenant",
      apiKeyHash: hashApiKey(TEST_TENANT_KEY),
      tier: "enterprise",
      dailyQuota: 5000,
      allowedVendors: ["*"],
      status: "active",
    });

    // Populate all 10 seeded genesis units from fixtures
    mockUnitsOnChain = {};
    for (const u of sepoliaUnitsFixture) {
      mockUnitsOnChain[String(u.unitId)] = {
        unitId: u.unitId,
        serial: u.serial,
        serialHash: u.serialHash,
        status: u.unitId === 2 ? 2 : (u.unitId === 9 ? 1 : (u.unitId === 10 ? 3 : 0)),
        level: u.unitId >= 3 && u.unitId <= 6 ? (u.unitId - 3) : 4,
        quantity: u.unitId === 7 ? 100 : (u.unitId === 1 ? 50 : 1),
        manufacturer: mfrWallet.address,
        currentOwner: ownerWallet.address,
        pendingReceiver: u.unitId === 9 ? "0xe88a5608b536bcc9d557823234baca9a00f2540b" : ethers.ZeroAddress,
        metadata: `Genesis Seeded Unit #${u.unitId}`,
        expiry: Math.floor(Date.now() / 1000) + 86400 * 730,
      };
    }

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
        return Promise.reject(new Error(`Unit does not exist: #${idStr}`));
      }
      return Promise.resolve({
        parentId: BigInt(0),
        rootId: BigInt(idStr),
        level: BigInt(u.level),
        quantity: BigInt(u.quantity),
        manufacturer: u.manufacturer,
        currentOwner: u.currentOwner,
        pendingReceiver: u.pendingReceiver,
        metadata: u.metadata,
        status: u.status,
        serialHash: u.serialHash,
        expiry: BigInt(u.expiry),
      });
    };
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
    if (origContract) process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = origContract;
    if (origChainId) process.env.NEXT_PUBLIC_CHAIN_ID = origChainId;
    setMockNeonPool(null);
    vi.restoreAllMocks();
  });

  // ==========================================================================
  // Suite 1: All 10 Seeded Genesis Units Resolution Matrix
  // ==========================================================================
  describe("1. All 10 Seeded Genesis Units Resolution Matrix", () => {
    it.each(sepoliaUnitsFixture)(
      "CHALLENGE-2-001: Unit #$unitId ($serial) bare hash lookup resolves without UNIT_NOT_FOUND",
      (item) => {
        const u = mockUnitsOnChain[String(item.unitId)];
        const result = evaluateTiers({
          unitId: item.unitId,
          totalUnitsOnChain: BigInt(14),
          unit: u,
          serial: item.serial,
          audience: "pos",
        });

        // Anti-counterfeiting invariant: genuine seeded unit must NOT trigger UNIT_NOT_FOUND
        expect(result.reason).not.toBe("UNIT_NOT_FOUND");
        expect(result.tiers.tier1_registered).toBe(true);

        if (u.status === 0) {
          expect(result.authentic).toBe(true);
          expect(result.tierFailed).toBeNull();
        } else if (u.status === 2) {
          // Unit 2 is sold (replay test)
          expect(result.authentic).toBe(false);
          expect(result.tierFailed).toBe(2);
          expect(result.reason).toBe("ALREADY_SOLD_REPLAY");
        } else if (u.status === 3) {
          // Unit 10 is rejected
          expect(result.authentic).toBe(false);
          expect(result.tierFailed).toBe(4);
          expect(result.reason).toBe("REJECTED_TRANSIT");
        }
      }
    );

    it.each(sepoliaUnitsFixture)(
      "CHALLENGE-2-002: Unit #$unitId ($serial) resolves via GS1 DataMatrix scan with dummy GTIN & LOT",
      (item) => {
        const u = mockUnitsOnChain[String(item.unitId)];
        // GS1 scan provides dummy GTIN & LOT alongside genuine serial
        const result = evaluateTiers({
          unitId: item.unitId,
          totalUnitsOnChain: BigInt(14),
          unit: u,
          gtin: "00300123456785",
          lot: "BATCH-89A",
          serial: item.serial,
          audience: "pos",
        });

        // Bare hash fallback must resolve seeded units even with dummy GTIN & LOT
        expect(result.reason).not.toBe("UNIT_NOT_FOUND");
        expect(result.tiers.tier1_registered).toBe(true);
      }
    );

    it.each(sepoliaUnitsFixture)(
      "CHALLENGE-2-003: Unit #$unitId ($serial) resolves via parsed GS1 Digital Link URL",
      (item) => {
        const url = `https://pharmatree.io/01/00300123456785/10/LOT-${item.unitId}/21/${item.serial}?17=261231`;
        const parsed = parseGs1DigitalLink(url);
        expect(parsed).not.toBeNull();
        expect(parsed?.serial).toBe(item.serial);

        const u = mockUnitsOnChain[String(item.unitId)];
        const result = evaluateTiers({
          unitId: item.unitId,
          totalUnitsOnChain: BigInt(14),
          unit: u,
          gtin: parsed!.gtin,
          lot: parsed!.lot,
          serial: parsed!.serial,
          audience: "pos",
        });

        expect(result.reason).not.toBe("UNIT_NOT_FOUND");
        expect(result.tiers.tier1_registered).toBe(true);
      }
    );

    it.each(sepoliaUnitsFixture)(
      "CHALLENGE-2-004: Unit #$unitId ($serial) consumer inspection allows unverified serial inspection",
      (item) => {
        const u = mockUnitsOnChain[String(item.unitId)];
        const result = evaluateTiers({
          unitId: item.unitId,
          totalUnitsOnChain: BigInt(14),
          unit: u,
          serial: undefined, // serial omitted by consumer searching by unitId
          audience: "consumer",
        });

        expect(result.reason).not.toBe("UNIT_NOT_FOUND");
        expect(result.tiers.tier1_registered).toBe(true);
        expect(result.dispensable).toBe(false);
        if (u.status === 0) {
          expect(result.packagingSerialVerified).toBe(false);
        }
      }
    );
  });

  // ==========================================================================
  // Suite 2: Forged Packaging Serials 100% Rejection Matrix
  // ==========================================================================
  describe("2. Forged Packaging Serials 100% Rejection Matrix", () => {
    it.each(sepoliaUnitsFixture)(
      "CHALLENGE-2-005: Unit #$unitId ($serial) 100% rejects forged serial mutations",
      (item) => {
        const u = mockUnitsOnChain[String(item.unitId)];
        const forgedMutations = [
          `FORGED_${item.serial}`,
          item.serial.slice(0, -1) + (item.serial.endsWith("A") ? "B" : "A"),
          item.serial.startsWith("X") ? `Z${item.serial.slice(1)}` : `X${item.serial.slice(1)}`,
          "99999999999999999999",
          "' OR 1=1 --",
          "<script>alert(1)</script>",
        ];

        for (const forged of forgedMutations) {
          // Rejection must be strict across BOTH pos and consumer audiences
          const posResult = evaluateTiers({
            unitId: item.unitId,
            totalUnitsOnChain: BigInt(14),
            unit: u,
            serial: forged,
            audience: "pos",
          });
          expect(posResult.authentic).toBe(false);
          expect(posResult.tierFailed).toBe(1);
          expect(posResult.reason).toBe("UNIT_NOT_FOUND");

          const consumerResult = evaluateTiers({
            unitId: item.unitId,
            totalUnitsOnChain: BigInt(14),
            unit: u,
            serial: forged,
            audience: "consumer",
          });
          expect(consumerResult.authentic).toBe(false);
          expect(consumerResult.tierFailed).toBe(1);
          expect(consumerResult.reason).toBe("UNIT_NOT_FOUND");
        }
      }
    );

    it("CHALLENGE-2-006: Cross-unit serial substitution attack is 100% rejected", () => {
      // Attacker copies serial from Unit #1 and presents it on Unit #2
      const unit2 = mockUnitsOnChain["2"];
      const serialFromUnit1 = sepoliaUnitsFixture[0].serial;

      const result = evaluateTiers({
        unitId: 2,
        totalUnitsOnChain: BigInt(14),
        unit: unit2,
        serial: serialFromUnit1,
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });
  });

  // ==========================================================================
  // Suite 3: Modern Domain-Separated Units Combinatorial Tampering Matrix
  // ==========================================================================
  describe("3. Modern Domain-Separated Units Combinatorial Tampering Matrix", () => {
    const validGtin = "00300123456785";
    const validLot = "BATCH-2026-OMEGA";
    const validSerial = "PTDOM77TESTSERIAL99";
    const modernDomainHash = computeSerialHash(validGtin, validLot, validSerial);

    const modernUnit: EvaluateTiersInput["unit"] = {
      parentId: "0",
      rootId: "20",
      level: 4,
      manufacturer: mfrWallet.address,
      currentOwner: ownerWallet.address,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: "1",
      metadata: "Modern Domain Hashed Unit",
      serialHash: modernDomainHash,
      expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
    };

    it("CHALLENGE-2-007: Modern domain unit resolves authentic when GTIN, LOT, and Serial all match", () => {
      const result = evaluateTiers({
        unitId: 20,
        totalUnitsOnChain: BigInt(25),
        unit: modernUnit,
        gtin: validGtin,
        lot: validLot,
        serial: validSerial,
        vendorAddress: ownerWallet.address,
        audience: "pos",
      });

      expect(result.authentic).toBe(true);
      expect(result.tierFailed).toBeNull();
      expect(result.dispensable).toBe(true);
      expect(result.packagingSerialVerified).toBe(true);
    });

    it("CHALLENGE-2-008: Modern domain unit strictly rejects tampered GTIN", () => {
      const result = evaluateTiers({
        unitId: 20,
        totalUnitsOnChain: BigInt(25),
        unit: modernUnit,
        gtin: "00300123456792", // Tampered GTIN
        lot: validLot,
        serial: validSerial,
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });

    it("CHALLENGE-2-009: Modern domain unit strictly rejects tampered LOT", () => {
      const result = evaluateTiers({
        unitId: 20,
        totalUnitsOnChain: BigInt(25),
        unit: modernUnit,
        gtin: validGtin,
        lot: "BATCH-FORGED-999", // Tampered LOT
        serial: validSerial,
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });

    it("CHALLENGE-2-010: Modern domain unit strictly rejects tampered Serial", () => {
      const result = evaluateTiers({
        unitId: 20,
        totalUnitsOnChain: BigInt(25),
        unit: modernUnit,
        gtin: validGtin,
        lot: validLot,
        serial: "PTDOM77TESTSERIAL98", // Tampered Serial
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });

    it("CHALLENGE-2-011: Bare hash fallback CANNOT bypass domain separation on modern domain units", () => {
      // Attacker attempts bare serial lookup without GTIN/LOT on modern domain-hashed unit
      const result = evaluateTiers({
        unitId: 20,
        totalUnitsOnChain: BigInt(25),
        unit: modernUnit,
        serial: validSerial, // Omitted GTIN & LOT
        audience: "pos",
      });

      expect(result.authentic).toBe(false);
      expect(result.tierFailed).toBe(1);
      expect(result.reason).toBe("UNIT_NOT_FOUND");
    });
  });

  // ==========================================================================
  // Suite 4: Mathematical Collision Resilience & Delimiter Invariance
  // ==========================================================================
  describe("4. Mathematical Collision Resilience & Delimiter Invariance", () => {
    it("CHALLENGE-2-012: Cryptographic ABI encoding prevents boundary sliding collisions", () => {
      // Verify that (gtin="12", lot="34") != (gtin="1", lot="234")
      const hash1 = computeSerialHash("12", "34", "SERIAL");
      const hash2 = computeSerialHash("1", "234", "SERIAL");
      expect(hash1).not.toBe(hash2);

      // Verify that empty lot does not collapse into serial
      const hash3 = computeSerialHash("GTIN", "", "LOTSERIAL");
      const hash4 = computeSerialHash("GTIN", "LOT", "SERIAL");
      expect(hash3).not.toBe(hash4);
    });

    it("CHALLENGE-2-013: Normalization is invariant across lowercase, whitespace, and hyphens", () => {
      const raw = "pt1-2026-x9y4-zdhj";
      const normalized = normalizeSerial(raw);
      expect(normalized).toBe("PT12026X9Y4ZDHJ");

      const withSpaces = "  PT1 - 2026 - X9Y4 - ZDHJ  ";
      expect(normalizeSerial(withSpaces)).toBe(normalized);

      // Keccak bare hash matches normalized serial hash
      const hashRaw = ethers.keccak256(ethers.toUtf8Bytes(normalized));
      const hashNormalized = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(withSpaces)));
      expect(hashRaw).toBe(hashNormalized);
    });

    it("CHALLENGE-2-014: GS1 parser fuzzing handles malformed strings without throwing", () => {
      const malformedInputs = [
        "",
        "    ",
        "https://not-gs1.com/random/path",
        "/01/123/10/LOT", // incomplete GTIN
        "/01/00300123456785/10/", // empty lot
        "javascript:alert(1)",
        "\x1d\x1d\x1d",
        "(01)00300123456785", // missing serial & lot
      ];

      for (const input of malformedInputs) {
        expect(() => parseGs1DigitalLink(input)).not.toThrow();
        expect(() => parseGs1ElementString(input)).not.toThrow();
      }
    });

    it("CHALLENGE-2-015: GTIN-14 check digit algorithm validates modulo 10 Luhn accurately", () => {
      // Valid GTIN-14 examples
      expect(isValidGtin14("00300123456785")).toBe(true);
      expect(isValidGtin14("00300123456789")).toBe(false); // Invalid check digit

      // formatGtin14 computes and pads valid check digit
      const formatted = formatGtin14("30012345678");
      expect(formatted.length).toBe(14);
      expect(isValidGtin14(formatted)).toBe(true);
    });
  });

  // ==========================================================================
  // Suite 5: Route Integration & Timing Normalization (/api/pos/verify)
  // ==========================================================================
  describe("5. Route Integration & Timing Normalization (/api/pos/verify)", () => {
    it("CHALLENGE-2-016: Route resolves unit by bare serial hash during GS1 scan without unitId", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          gtin: "00300123456785",
          lot: "BATCH-89A",
          serial: sepoliaUnitsFixture[0].serial, // Unit #1 serial
          audience: "pos",
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.authentic).toBe(true);
      expect(data.unit.id).toBe(1);
    });

    it("CHALLENGE-2-017: Route strictly rejects forged serial with HTTP 404 UNIT_NOT_FOUND", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          serial: "FORGED_SERIAL_CRITICAL_TEST",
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

    it("CHALLENGE-2-018: Route consumer inspection returns HTTP 200 without serial", async () => {
      const req = new NextRequest("http://localhost:3000/api/pos/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": TEST_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: 1,
          audience: "consumer",
          // serial intentionally omitted
        }),
      });

      const res = await posVerifyPost(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.authentic).toBe(true);
      expect(data.unit.id).toBe(1);
    });
  });
});
