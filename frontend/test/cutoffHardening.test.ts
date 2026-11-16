import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ethers } from "ethers";
import {
  assertValidLegacyCutoff,
  loadLegacyCutoff,
  MAX_ALLOWED_LEGACY_CUTOFF,
  getLegacyBareHashMaxUnitId,
  LEGACY_BARE_HASH_MAX_UNIT_ID,
} from "@/lib/server/cutoffConfig";
import { evaluateTiers, EvaluateTiersInput } from "@/lib/tierEvaluator";
import { computeSerialHash } from "@/lib/domainSeparation";

describe("Milestone 2: Server-Only Legacy Bare-Hash Cutoff Hardening", () => {
  const origEnvNextPublic = process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID;
  const origEnvBare = process.env.LEGACY_BARE_HASH_MAX_UNIT_ID;

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID;
    delete process.env.LEGACY_BARE_HASH_MAX_UNIT_ID;
  });

  afterEach(() => {
    if (origEnvNextPublic !== undefined) {
      process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID = origEnvNextPublic;
    } else {
      delete process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID;
    }
    if (origEnvBare !== undefined) {
      process.env.LEGACY_BARE_HASH_MAX_UNIT_ID = origEnvBare;
    } else {
      delete process.env.LEGACY_BARE_HASH_MAX_UNIT_ID;
    }
  });

  describe("1. assertValidLegacyCutoff Invariant Enforcement", () => {
    it("should accept valid integers between 0 and 14 inclusive", () => {
      expect(assertValidLegacyCutoff(0)).toBe(0);
      expect(assertValidLegacyCutoff(1)).toBe(1);
      expect(assertValidLegacyCutoff(10)).toBe(10);
      expect(assertValidLegacyCutoff(14)).toBe(14);
      expect(MAX_ALLOWED_LEGACY_CUTOFF).toBe(14);
    });

    it("should throw SECURITY_INVARIANT_VIOLATION when cutoff exceeds 14 (15, 20)", () => {
      expect(() => assertValidLegacyCutoff(15)).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: 15/
      );
      expect(() => assertValidLegacyCutoff(20)).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: 20/
      );
      expect(() => assertValidLegacyCutoff(100)).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: 100/
      );
    });

    it("should throw SECURITY_INVARIANT_VIOLATION for negative numbers (-1, -10)", () => {
      expect(() => assertValidLegacyCutoff(-1)).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: -1/
      );
      expect(() => assertValidLegacyCutoff(-10)).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: -10/
      );
    });

    it("should throw SECURITY_INVARIANT_VIOLATION for non-integers, NaN, and Infinity", () => {
      expect(() => assertValidLegacyCutoff(NaN)).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: NaN/
      );
      expect(() => assertValidLegacyCutoff(10.5)).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: 10\.5/
      );
      expect(() => assertValidLegacyCutoff(Infinity)).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: Infinity/
      );
    });
  });

  describe("2. loadLegacyCutoff Server Manifest Loading", () => {
    it("should load 14 by default from the sepolia deployment manifest", () => {
      expect(loadLegacyCutoff()).toBe(14);
    });

    it("should accept valid custom manifests <= 14", () => {
      expect(loadLegacyCutoff({ legacyBareHashMaxUnitId: 10 })).toBe(10);
      expect(loadLegacyCutoff({ legacyBareHashMaxUnitId: 0 })).toBe(0);
      expect(loadLegacyCutoff({ legacyBareHashMaxUnitId: 14 })).toBe(14);
    });

    it("should throw SECURITY_INVARIANT_VIOLATION if custom manifest has cutoff > 14", () => {
      expect(() => loadLegacyCutoff({ legacyBareHashMaxUnitId: 15 })).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: 15/
      );
      expect(() => loadLegacyCutoff({ legacyBareHashMaxUnitId: 25 })).toThrowError(
        /SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14\. Found: 25/
      );
    });
  });

  describe("3. Elimination of NEXT_PUBLIC_ Environment Variable Tampering", () => {
    it("should ignore NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID override attempts completely", () => {
      process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID = "20";
      expect(getLegacyBareHashMaxUnitId()).toBe(14);
      expect(LEGACY_BARE_HASH_MAX_UNIT_ID).toBe(14);
    });

    it("should ignore LEGACY_BARE_HASH_MAX_UNIT_ID environment variable attempts", () => {
      process.env.LEGACY_BARE_HASH_MAX_UNIT_ID = "999";
      expect(getLegacyBareHashMaxUnitId()).toBe(14);
    });
  });

  describe("4. 5-Tier Evaluator Enforcement for Unit 15 vs Legacy Units", () => {
    const dummyMfr = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
    const dummyOwner = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";

    it("should allow authentic verification for legacy unit #14 with bare serial hash", () => {
      const bareSerial = "LEGACY_SERIAL_14";
      const bareHash = ethers.keccak256(ethers.toUtf8Bytes(bareSerial));

      const input: EvaluateTiersInput = {
        unitId: 14,
        totalUnitsOnChain: BigInt(20),
        serial: bareSerial,
        unit: {
          parentId: "0",
          rootId: "14",
          level: 4,
          manufacturer: dummyMfr,
          currentOwner: dummyOwner,
          pendingReceiver: ethers.ZeroAddress,
          status: 0,
          quantity: "1",
          metadata: "Legacy Product",
          serialHash: bareHash,
        },
      };

      const res = evaluateTiers(input);
      expect(res.authentic).toBe(true);
      expect(res.packagingSerialVerified).toBe(true);
      expect(res.tiers.tier1_registered).toBe(true);
    });

    it("should strictly reject unit #15 with bare hash under default cutoff", () => {
      const bareSerial = "BARE_SERIAL_15";
      const bareHash = ethers.keccak256(ethers.toUtf8Bytes(bareSerial));

      const input: EvaluateTiersInput = {
        unitId: 15,
        totalUnitsOnChain: BigInt(20),
        serial: bareSerial,
        unit: {
          parentId: "0",
          rootId: "15",
          level: 4,
          manufacturer: dummyMfr,
          currentOwner: dummyOwner,
          pendingReceiver: ethers.ZeroAddress,
          status: 0,
          quantity: "1",
          metadata: "Modern Product",
          serialHash: bareHash,
        },
      };

      const res = evaluateTiers(input);
      expect(res.authentic).toBe(false);
      expect(res.tierFailed).toBe(1);
      expect(res.reason).toBe("UNIT_NOT_FOUND");
    });

    it("should reject unit #15 with bare hash even if an invalid cutoff (e.g. 20) is attempted", () => {
      const bareSerial = "BARE_SERIAL_15";
      const bareHash = ethers.keccak256(ethers.toUtf8Bytes(bareSerial));

      const input: EvaluateTiersInput = {
        unitId: 15,
        totalUnitsOnChain: BigInt(20),
        serial: bareSerial,
        legacyBareHashMaxUnitId: 20, // Tampering attempt: should fail closed
        unit: {
          parentId: "0",
          rootId: "15",
          level: 4,
          manufacturer: dummyMfr,
          currentOwner: dummyOwner,
          pendingReceiver: ethers.ZeroAddress,
          status: 0,
          quantity: "1",
          metadata: "Modern Product",
          serialHash: bareHash,
        },
      };

      const res = evaluateTiers(input);
      expect(res.authentic).toBe(false);
      expect(res.tierFailed).toBe(1);
      expect(res.reason).toBe("UNIT_NOT_FOUND");
    });

    it("should allow unit #15 to pass when correctly domain-separated with PT1 hash", () => {
      const gtin = "00300012345678";
      const lot = "LOT-2026";
      const serial = "SERIAL-PT1-15";
      const domainHash = computeSerialHash(gtin, lot, serial);

      const input: EvaluateTiersInput = {
        unitId: 15,
        totalUnitsOnChain: BigInt(20),
        serial,
        gtin,
        lot,
        unit: {
          parentId: "0",
          rootId: "15",
          level: 4,
          manufacturer: dummyMfr,
          currentOwner: dummyOwner,
          pendingReceiver: ethers.ZeroAddress,
          status: 0,
          quantity: "1",
          metadata: "Amoxicillin 500mg",
          serialHash: domainHash,
        },
      };

      const res = evaluateTiers(input);
      expect(res.authentic).toBe(true);
      expect(res.packagingSerialVerified).toBe(true);
      expect(res.tiers.tier1_registered).toBe(true);
    });
  });
});
