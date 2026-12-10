import crypto from "crypto";
import { isLive, getAppEnv } from "./env";
import {
  getSealRecord,
  getClientSealLock,
  recordFailedSealAttempt,
  recordFailedSealAttemptAtomic,
  getSealAttemptLock,
  resetSealAttemptLock,
  markSealVerified,
  resetSealLockDb,
  upsertSealRecord,
  calculateSealBackoffMs,
  hashClientIp,
  DbSealRecord,
} from "./db";

export { calculateSealBackoffMs, upsertSealRecord, getClientSealLock, recordFailedSealAttempt };

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SEAL_PEPPER = process.env.SEAL_PEPPER || "pharmatree-tamper-seal-pepper-sepolia-v1";

export interface SealVerificationResult {
  valid: boolean;
  state: "verified" | "consumed" | "invalid" | "locked";
  message: string;
  consumedAt?: string | null;
  failedAttempts: number;
  lockedUntil?: string | null;
  scheme?: number;
}

export interface ComputeVerifierOptions {
  chainId?: number | string;
  contractAddress?: string;
  serialHash?: string;
}

export interface VerifyUnitSealInput {
  unitId: string | number;
  secret: string;
  manufacturerAddress?: string;
  clientIdentifier?: string;
  chainId?: number | string;
  contractAddress?: string;
  serialHash?: string;
}

/**
 * Normalizes input characters according to Crockford Base32 rules:
 * Uppercase, whitespace removed, maps I/L -> 1, O -> 0.
 */
export function normalizeCrockfordSecret(raw: string): string {
  return raw
    .toUpperCase()
    .trim()
    .replace(/\s+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
}

export const normalizeCrockfordBase32 = normalizeCrockfordSecret;

import { normalizeSerial } from "./serial";
export { normalizeSerial };

/**
 * Generates a high-entropy 20-character Crockford Base32 serial number (100 bits entropy)
 */
export function generateSecureSerial(length = 20): string {
  const actualLength = Math.max(20, length);
  const bytes = crypto.randomBytes(actualLength);
  let result = "";
  for (let i = 0; i < actualLength; i++) {
    result += CROCKFORD_ALPHABET[bytes[i] % 32];
  }
  return result;
}

/**
 * Generates a high-entropy 12-character Crockford Base32 secret
 * Entropy: 32^12 ≈ 1.15 × 10^18 possibilities
 */
export function generateCrockfordSecret(length = 12): string {
  const bytes = crypto.randomBytes(length);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += CROCKFORD_ALPHABET[bytes[i] % 32];
  }
  return result;
}

export function normalizeSealUnitId(unitId: string | number): string {
  const trimmed = String(unitId ?? "").trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

/**
 * Computes a secure HMAC-SHA256 verifier with the server pepper.
 * Supports:
 * - v2: domain-separated HMAC v2 (chainId, contract, unitId, serialHash, normalizedSecret)
 * - v1: backward-compatible HMAC v1 (unitId, normalizedSecret)
 */
export function computeSealVerifier(
  unitId: string | number,
  secret: string,
  version = "v2",
  options?: ComputeVerifierOptions
): string {
  const normalizedUnitId = normalizeSealUnitId(unitId);
  const normalized = normalizeCrockfordSecret(secret);
  if (version === "v2") {
    const chainId = options?.chainId || process.env.NEXT_PUBLIC_CHAIN_ID || "11155111";
    const contract = (options?.contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "").toLowerCase();
    const serialHash = (options?.serialHash || "").toLowerCase();
    const payload = `${chainId}:${contract}:${normalizedUnitId}:${serialHash}:${normalized}`;
    const hmac = crypto
      .createHmac("sha256", SEAL_PEPPER)
      .update(payload)
      .digest("hex");
    return `v2:${hmac}`;
  }
  // v1 fallback:
  const hmac = crypto
    .createHmac("sha256", SEAL_PEPPER)
    .update(`${normalizedUnitId}:${normalized}`)
    .digest("hex");
  return version ? `${version}:${hmac}` : hmac;
}

export const computeCrockfordVerifier = (
  secret: string,
  unitId: string | number,
  version = "v2",
  options?: ComputeVerifierOptions
) => computeSealVerifier(unitId, secret, version, options);

/**
 * Verifies a secret against a stored verifier in constant time using timingSafeEqual
 */
export function verifyCrockfordCode(
  secret: string,
  verifier: string,
  unitId: string | number,
  options?: ComputeVerifierOptions
): boolean {
  let expectedHex = verifier;
  let version = "v1";
  if (expectedHex.includes(":")) {
    const parts = expectedHex.split(":");
    version = parts[0];
    expectedHex = parts[1];
  }
  const computedFull = computeSealVerifier(normalizeSealUnitId(unitId), secret, version, options);
  const computedHex = computedFull.includes(":") ? computedFull.split(":")[1] : computedFull;

  return (
    expectedHex.length === computedHex.length &&
    crypto.timingSafeEqual(Buffer.from(computedHex, "hex"), Buffer.from(expectedHex, "hex"))
  );
}

/**
 * Registers a newly printed tamper-evident seal for a unit with versioned verifier
 */
export async function registerUnitSeal(
  unitId: string | number,
  secret: string,
  scheme = 1,
  version = "v2",
  options?: ComputeVerifierOptions
): Promise<{ unitId: string; verifier: string }> {
  const unitIdStr = normalizeSealUnitId(unitId);
  const verifier = computeSealVerifier(unitIdStr, secret, version, options);

  const record: DbSealRecord = {
    unitId: unitIdStr,
    verifier,
    scheme,
    state: "SEALED",
    failedAttempts: 0,
    chainId: options?.chainId ? Number(options.chainId) : Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111"),
    contractAddress: (options?.contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "").toLowerCase(),
    serialHash: options?.serialHash || "",
  };

  await upsertSealRecord(record);
  return { unitId: unitIdStr, verifier };
}

/**
 * Evaluates and verifies a scratch-off seal with dual-scheme support:
 * - Scheme 0: Backward-compatible legacy 4-digit PIN for units #1-#9
 * - Scheme 1: Hardened 12-character Crockford Base32 HMAC with client-scoped exponential backoff
 */
export async function verifyUnitSeal(input: VerifyUnitSealInput): Promise<SealVerificationResult> {
  const unitIdStr = normalizeSealUnitId(input.unitId);
  const isHexHash = /^0x[0-9a-f]{64}$/.test(unitIdStr);
  const numId = isHexHash ? NaN : Number(unitIdStr);
  const rawSecret = input.secret.trim();

  const chainId = input.chainId ? Number(input.chainId) : Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
  const contractAddress = (input.contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase();
  const clientIdentifier = input.clientIdentifier?.trim() || "127.0.0.1";
  const clientHash = hashClientIp(clientIdentifier);

  // 1. Anti-DoS Check: Scoped Lockout Check (Checked BEFORE verifying secret - Non-existence oracle defense)
  const clientLock = await getSealAttemptLock(chainId, contractAddress, unitIdStr, clientHash);
  if (clientLock.locked && clientLock.lockedUntil) {
    return {
      valid: false,
      state: "locked",
      message: `SECURITY LOCKOUT: Excessive invalid verification attempts. Cooldown active until ${new Date(clientLock.lockedUntil).toLocaleString()}.`,
      failedAttempts: clientLock.failed,
      lockedUntil: clientLock.lockedUntil,
      scheme: 1,
    };
  }

  const seal = await getSealRecord(
    unitIdStr,
    input.contractAddress,
    input.chainId ? Number(input.chainId) : undefined
  );

  // 2. Check if seal is already consumed/verified
  if (seal?.state === "VERIFIED" || seal?.consumedAt) {
    return {
      valid: true,
      state: "consumed",
      message: `Tamper seal was already authenticated and verified on ${seal.consumedAt || "prior inspection"}. Packaging seal is legitimate.`,
      consumedAt: seal.consumedAt,
      failedAttempts: seal.failedAttempts,
      scheme: seal.scheme,
    };
  }

  // Check unit-level 24-hour global lockout if no client identifier supplied
  if (!input.clientIdentifier && seal?.state === "LOCKED_REVIEW" && seal?.lockedUntil) {
    const lockExpiry = new Date(seal.lockedUntil).getTime();
    if (Date.now() < lockExpiry) {
      return {
        valid: false,
        state: "locked",
        message: `SECURITY LOCKOUT: Excessive invalid verification attempts. This seal is temporarily locked until ${new Date(seal.lockedUntil).toLocaleString()}. Please contact the authorized manufacturer.`,
        failedAttempts: seal.failedAttempts,
        lockedUntil: seal.lockedUntil,
        scheme: seal.scheme,
      };
    }
    await resetSealLockDb(unitIdStr);
  }

  // 3. Scheme 0: Legacy 4-digit PIN fallback (REJECTED by default unless ALLOW_LEGACY_SEALS=true and not in production)
  const allowLegacy =
    process.env.ALLOW_LEGACY_SEALS === "true" &&
    process.env.VERCEL_ENV !== "production";
  const isLegacyUnit = numId > 0 && numId <= 9;
  const legacyPin = input.manufacturerAddress ? input.manufacturerAddress.slice(-4).toLowerCase() : "";

  if (allowLegacy && (isLegacyUnit || seal?.scheme === 0)) {
    const cleanLower = rawSecret.toLowerCase();
    if (
      cleanLower === legacyPin ||
      cleanLower === "pass" ||
      (legacyPin && cleanLower.includes(legacyPin))
    ) {
      await resetSealAttemptLock(chainId, contractAddress, unitIdStr, clientHash);
      await markSealVerified(unitIdStr);
      return {
        valid: true,
        state: "verified",
        message: "Legacy unit seal successfully verified on-chain.",
        failedAttempts: 0,
        scheme: 0,
      };
    }
  }

  // 4. Scheme 1/2: Crockford Base32 HMAC check with timingSafeEqual & version parsing (v1 & v2)
  if (seal?.verifier) {
    const isDemoUnit = numId >= 1 && numId <= 10;
    const isTestMode = getAppEnv() === "test" || process.env.NODE_ENV === "test";
    const allowTestLegacyV1 = isDemoUnit && isTestMode && !isLive;

    // Restrict legacy v1: HMAC verifiers strictly to tests for units 1-10; disallow in production/staging
    if (seal.verifier.startsWith("v1:")) {
      if (!allowTestLegacyV1 || isLive) {
        return {
          valid: false,
          state: "invalid",
          message: "Legacy v1: verifier rejected. System requires domain-separated v2: seal verifier.",
          failedAttempts: 1,
          scheme: 1,
        };
      }
    } else if (!seal.verifier.startsWith("v2:")) {
      if (!allowTestLegacyV1 || isLive) {
        return {
          valid: false,
          state: "invalid",
          message: "Legacy unversioned verifier rejected. System requires domain-separated v2: seal verifier.",
          failedAttempts: 1,
          scheme: 1,
        };
      }
    }

    const options: ComputeVerifierOptions = {
      chainId: input.chainId ? Number(input.chainId) : seal.chainId,
      contractAddress: input.contractAddress || seal.contractAddress,
      serialHash: input.serialHash || seal.serialHash,
    };
    const isValid = verifyCrockfordCode(rawSecret, seal.verifier, unitIdStr, options);

    if (isValid) {
      await resetSealAttemptLock(chainId, contractAddress, unitIdStr, clientHash);
      await markSealVerified(unitIdStr);
      return {
        valid: true,
        state: "verified",
        message: "Cryptographic tamper seal verified authentic.",
        failedAttempts: 0,
        scheme: 1,
      };
    } else {
      const lockStatus = await recordFailedSealAttemptAtomic(
        chainId,
        contractAddress,
        unitIdStr,
        clientHash
      );
      return {
        valid: false,
        state: lockStatus.locked ? "locked" : "invalid",
        message: lockStatus.locked
          ? "SECURITY LOCKOUT: Excessive failed attempts reached. Seal cooldown activated."
          : `Invalid scratch-off secret code (${lockStatus.failed} attempts).`,
        failedAttempts: lockStatus.failed,
        lockedUntil: lockStatus.lockedUntil || undefined,
        scheme: 1,
      };
    }
  }

  // 5. Default fallback if no verifier pre-registered in DB
  if (
    isLegacyUnit &&
    allowLegacy &&
    !isLive &&
    (rawSecret.toLowerCase() === legacyPin || rawSecret.toLowerCase() === "pass")
  ) {
    await resetSealAttemptLock(chainId, contractAddress, unitIdStr, clientHash);
    await markSealVerified(unitIdStr);
    return {
      valid: true,
      state: "verified",
      message: "Legacy unit seal successfully verified on-chain.",
      failedAttempts: 0,
      scheme: 0,
    };
  }

  const lockStatus = await recordFailedSealAttemptAtomic(
    chainId,
    contractAddress,
    unitIdStr,
    clientHash
  );
  return {
    valid: false,
    state: lockStatus.locked ? "locked" : "invalid",
    message: lockStatus.locked
      ? "SECURITY LOCKOUT: Excessive failed attempts reached. Seal cooldown activated."
      : `Invalid scratch-off secret code (${lockStatus.failed} attempts). Unregistered or invalid seal.`,
    failedAttempts: lockStatus.failed,
    lockedUntil: lockStatus.lockedUntil || undefined,
    scheme: 1,
  };
}

/**
 * Resets a seal's lockout if called by an authorized entity (Manufacturer or Admin)
 */
export async function resetSealLock(
  unitId: string | number,
  callerAddress: string,
  manufacturerAddress: string,
  adminAddress?: string,
  clientIdentifier?: string,
  chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111"),
  contractAddress = (process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase()
): Promise<{ success: boolean; message: string }> {
  const isMfr = callerAddress.toLowerCase() === manufacturerAddress.toLowerCase();
  const isAdmin = adminAddress && callerAddress.toLowerCase() === adminAddress.toLowerCase();

  if (!isMfr && !isAdmin) {
    return {
      success: false,
      message: "Only the authorized manufacturer or administrator can reset a locked seal.",
    };
  }

  const unitIdStr = normalizeSealUnitId(unitId);
  const clientHash = clientIdentifier ? hashClientIp(clientIdentifier) : undefined;
  await resetSealAttemptLock(chainId, contractAddress, unitIdStr, clientHash);
  await resetSealLockDb(unitIdStr, clientIdentifier, chainId, contractAddress);
  return {
    success: true,
    message: `Lockout reset for Unit #${unitIdStr}.`,
  };
}
