import { describe, it, expect, beforeEach } from "vitest";
import {
  normalizeCrockfordBase32,
  generateCrockfordSecret,
  computeCrockfordVerifier,
  verifyCrockfordCode,
  calculateSealBackoffMs,
  verifyUnitSeal,
  resetSealLock,
  registerUnitSeal,
} from "../src/lib/sealVerifier";
import { getClientSealLock, resetSealLockDb, resetInMemorySealAttempts } from "../src/lib/db";

describe("Seal Verifier & Anti-DoS Logic", () => {
  beforeEach(async () => {
    resetInMemorySealAttempts();
    await resetSealLockDb("101");
    await resetSealLockDb("102");
    await resetSealLockDb("105");
    await resetSealLockDb("999999");
  });

  describe("Crockford Base32 Normalization & Secret Generation", () => {
    it("should normalize ambiguous characters (I/i/l/L -> 1, O/o -> 0)", () => {
      expect(normalizeCrockfordBase32("ilo-ILO")).toBe("110-110");
      expect(normalizeCrockfordBase32("ab-cd-ef")).toBe("AB-CD-EF");
      expect(normalizeCrockfordBase32("  7w x9  ")).toBe("7WX9");
    });

    it("should generate 12-character high-entropy Crockford secrets", () => {
      const secret = generateCrockfordSecret();
      expect(secret.length).toBe(12);
      expect(normalizeCrockfordBase32(secret)).toBe(secret);
    });

    it("should generate versioned HMAC verifiers with v2: prefix (and support legacy v1:)", () => {
      const secret = "J8K9MNP23456";
      const verifierV2 = computeCrockfordVerifier(secret, "101", "v2", {
        chainId: 11155111,
        contractAddress: "0x1234567890123456789012345678901234567890",
        serialHash: "0xabcdef1234567890",
      });
      expect(verifierV2.startsWith("v2:")).toBe(true);
      expect(verifierV2.length).toBe(67); // 'v2:' (3 chars) + 64-char SHA256 hex digest

      const verifierV1 = computeCrockfordVerifier(secret, "101", "v1");
      expect(verifierV1.startsWith("v1:")).toBe(true);
      expect(verifierV1.length).toBe(67);
    });

    it("should verify correct codes using constant-time timingSafeEqual across v1 and v2", () => {
      const secret = "J8K9MNP23456";
      const opts = {
        chainId: 11155111,
        contractAddress: "0x1234567890123456789012345678901234567890",
        serialHash: "0xabcdef1234567890",
      };
      const verifierV2 = computeCrockfordVerifier(secret, "101", "v2", opts);
      expect(verifyCrockfordCode("J8K9MNP23456", verifierV2, "101", opts)).toBe(true);
      expect(verifyCrockfordCode("j8k9mnp23456", verifierV2, "101", opts)).toBe(true); // Case-insensitive
      expect(verifyCrockfordCode("WRONGCODE123", verifierV2, "101", opts)).toBe(false);
      expect(verifyCrockfordCode("J8K9MNP23456", verifierV2, "999", opts)).toBe(false); // Unit ID bound

      // Legacy v1 verifier verification
      const verifierV1 = computeCrockfordVerifier(secret, "101", "v1");
      expect(verifyCrockfordCode("J8K9MNP23456", verifierV1, "101")).toBe(true);
    });
  });

  describe("Exponential Backoff Timing (SEC-P1-06)", () => {
    it("should enforce correct backoff delays based on failure count", () => {
      expect(calculateSealBackoffMs(0)).toBe(0);
      expect(calculateSealBackoffMs(1)).toBe(0);
      expect(calculateSealBackoffMs(2)).toBe(0);
      expect(calculateSealBackoffMs(3)).toBe(30 * 1000); // 30 seconds
      expect(calculateSealBackoffMs(4)).toBe(2 * 60 * 1000); // 2 minutes
      expect(calculateSealBackoffMs(5)).toBe(24 * 60 * 60 * 1000); // 24 hours
      expect(calculateSealBackoffMs(20)).toBe(24 * 60 * 60 * 1000); // 24 hours
    });
  });

  describe("Atomic Seal Guess Lockout & Anti-DoS Protection (SEC-P1-06)", () => {
    it("should isolate lockout to the attacker IP while legitimate client verifies successfully", async () => {
      const unitId = "101";
      const secret = "A1B2C3D4E5F6";
      await registerUnitSeal(unitId, secret);

      const attackerIp = "198.51.100.1";
      const legitimateIp = "203.0.113.42";

      // Attacker attempts 5 wrong guesses
      for (let i = 0; i < 5; i++) {
        const res = await verifyUnitSeal({
          unitId,
          secret: "BADGUESS0000",
          clientIdentifier: attackerIp,
        });
        expect(res.valid).toBe(false);
      }

      // Attacker is now locked out
      const attackerLock = await getClientSealLock(unitId, attackerIp);
      expect(attackerLock.locked).toBe(true);

      const attackerLockedRes = await verifyUnitSeal({
        unitId,
        secret,
        clientIdentifier: attackerIp,
      });
      expect(attackerLockedRes.state).toBe("locked");
      expect(attackerLockedRes.valid).toBe(false);

      // Legitimate dispensary on different IP is NOT locked out and succeeds
      const legitRes = await verifyUnitSeal({
        unitId,
        secret,
        clientIdentifier: legitimateIp,
      });
      expect(legitRes.valid).toBe(true);
      expect(legitRes.state).toBe("verified");
    });

    it("should atomically record 20 parallel wrong guesses, produce failed = 20, lock at thresholds, and reset on success", async () => {
      const unitId = "105";
      const secret = "PARALLEL1234";
      await registerUnitSeal(unitId, secret);

      const attackerIp = "198.51.100.77";

      // Fire 20 parallel wrong guesses simultaneously
      const parallelGuesses = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          verifyUnitSeal({
            unitId,
            secret: `WRONG_GUESS_${i}`,
            clientIdentifier: attackerIp,
          })
        )
      );

      // All 20 wrong guesses must fail
      for (const res of parallelGuesses) {
        expect(res.valid).toBe(false);
      }

      // Final lock state must reflect exactly 20 failures (zero lost updates)
      const lockState = await getClientSealLock(unitId, attackerIp);
      expect(lockState.failedAttempts).toBe(20);
      expect(lockState.locked).toBe(true);
      expect(lockState.lockedUntil).toBeDefined();

      // Lock duration must be 24 hours (threshold >= 5)
      const lockTimeMs = new Date(lockState.lockedUntil!).getTime();
      expect(lockTimeMs - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);

      // Subsequent attempt gets immediate lockout response
      const blockedRes = await verifyUnitSeal({
        unitId,
        secret,
        clientIdentifier: attackerIp,
      });
      expect(blockedRes.state).toBe("locked");
      expect(blockedRes.valid).toBe(false);

      // Authorized reset clears lockout
      const resetRes = await resetSealLock(
        unitId,
        "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
        "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
        undefined,
        attackerIp
      );
      expect(resetRes.success).toBe(true);

      // Now legitimate secret verification succeeds and resets failure count
      const successRes = await verifyUnitSeal({
        unitId,
        secret,
        clientIdentifier: attackerIp,
      });
      expect(successRes.valid).toBe(true);
      expect(successRes.state).toBe("verified");
      expect(successRes.failedAttempts).toBe(0);
    });

    it("should present identical lock response for non-existent unit (non-existence oracle defense)", async () => {
      const nonExistentUnit = "999999";
      const clientIp = "203.0.113.99";

      // 5 failed attempts on non-existent unit
      for (let i = 0; i < 5; i++) {
        await verifyUnitSeal({
          unitId: nonExistentUnit,
          secret: "GUESS",
          clientIdentifier: clientIp,
        });
      }

      const lockedRes = await verifyUnitSeal({
        unitId: nonExistentUnit,
        secret: "ANY_SECRET",
        clientIdentifier: clientIp,
      });
      expect(lockedRes.valid).toBe(false);
      expect(lockedRes.state).toBe("locked");
      expect(lockedRes.message).toContain("SECURITY LOCKOUT");
    });

    it("should allow authorized manufacturer or admin to reset lockout", async () => {
      const unitId = "102";
      const secret = "X7Y8Z9W01234";
      await registerUnitSeal(unitId, secret);

      const attackerIp = "192.0.2.99";
      for (let i = 0; i < 4; i++) {
        await verifyUnitSeal({
          unitId,
          secret: "WRONG",
          clientIdentifier: attackerIp,
        });
      }

      // Unauthorized party cannot reset
      const badReset = await resetSealLock(
        unitId,
        "0x000000000000000000000000000000000000dEaD",
        "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
        "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537"
      );
      expect(badReset.success).toBe(false);

      // Authorized manufacturer successfully resets
      const goodReset = await resetSealLock(
        unitId,
        "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
        "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537"
      );
      expect(goodReset.success).toBe(true);

      // Lockout is cleared
      const lockAfter = await getClientSealLock(unitId, attackerIp);
      expect(lockAfter.locked).toBe(false);
    });
  });
});
