import { ethers } from "ethers";
import { computeSerialHash } from "./serial";
import { isLive } from "./env";
import { getLegacyBareHashMaxUnitId, assertValidLegacyCutoff } from "./pharmaTree";

export interface EvaluateTiersInput {
  unitId: number;
  totalUnitsOnChain: bigint;
  serial?: string;
  gtin?: string;
  lot?: string;
  legacyBareHashMaxUnitId?: number;
  allowLegacySeals?: boolean;
  audience?: "pos" | "consumer";
  unit?: {
    parentId: string;
    rootId: string;
    level: number;
    manufacturer: string;
    currentOwner: string;
    pendingReceiver: string;
    status: number;
    quantity: string;
    metadata: string;
    serialHash?: string;
    expiry?: number | bigint;
    isRecalled?: boolean;
  } | null;
  vendorAddress?: string;
  scratchSecret?: string;
  sealRecord?: {
    state?: string;
    consumedAt?: string | null;
    failedAttempts?: number;
    lockedUntil?: string | null;
  } | null;
}

export interface EvaluateTiersResult {
  authentic: boolean;
  dispensable: boolean;
  blockReason: string | null;
  tierFailed: number | null;
  reason: string | null;
  message: string;
  tiers: {
    tier1_registered: boolean;
    tier2_unsold: boolean;
    tier3_custodyMatch: boolean;
    tier4_integrity: boolean;
    tier5_tamperValid: boolean;
  };
  diversionDetected: boolean;
  tamperSealStatus: "verified" | "unverified" | "invalid" | "consumed" | "locked" | "not_required" | "unavailable" | "not_provisioned";
  packagingSerialVerified?: boolean;
  serialVerified?: boolean;
}

/**
 * Pure evaluation function for the 5-Tier Anti-Counterfeiting Engine.
 * Usable without browser, database, or RPC dependencies.
 */
export function evaluateTiers(input: EvaluateTiersInput): EvaluateTiersResult {
  const {
    unitId,
    totalUnitsOnChain,
    serial,
    allowLegacySeals,
    audience = "pos",
    unit,
    vendorAddress,
    scratchSecret,
    sealRecord,
  } = input;

  // 1. Tier 1: Bounds check on total registered units
  if (BigInt(unitId) > totalUnitsOnChain || unitId <= 0) {
    return {
      authentic: false,
      dispensable: false,
      blockReason: "UNREGISTERED_ID",
      tierFailed: 1,
      reason: "UNREGISTERED_ID",
      message: `COUNTERFEIT ALERT: Unit #${unitId} does not exist in the official PharmaTree registry (total registered units: ${totalUnitsOnChain.toString()}).`,
      tiers: {
        tier1_registered: false,
        tier2_unsold: false,
        tier3_custodyMatch: false,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
    };
  }

  if (!unit) {
    return {
      authentic: false,
      dispensable: false,
      blockReason: "UNIT_NOT_FOUND",
      tierFailed: 1,
      reason: "UNIT_NOT_FOUND",
      message: "Unit details could not be retrieved for the specified identifier or serial.",
      tiers: {
        tier1_registered: false,
        tier2_unsold: false,
        tier3_custodyMatch: false,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
    };
  }

  // Tier 1b: Genesis manufacturer address check
  if (!unit.manufacturer || unit.manufacturer === ethers.ZeroAddress) {
    return {
      authentic: false,
      dispensable: false,
      blockReason: "UNREGISTERED_MANUFACTURER",
      tierFailed: 1,
      reason: "UNREGISTERED_MANUFACTURER",
      message: "COUNTERFEIT ALERT: Unit has zero address manufacturer. Invalid genesis state.",
      tiers: {
        tier1_registered: false,
        tier2_unsold: false,
        tier3_custodyMatch: false,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
    };
  }

  // Tier 1c: Serial verification (Anti-Enumeration & Forgery Prevention)
  // If unit has a registered serialHash, require correct matching serial.
  // Missing or wrong serial returns the exact same UNIT_NOT_FOUND response as a non-existent unit.
  let isSerialValid = false;
  let packagingSerialVerified = false;

  if (
    unit.serialHash &&
    unit.serialHash !== ethers.ZeroHash &&
    unit.serialHash !== "0x0000000000000000000000000000000000000000000000000000000000000000"
  ) {
    const raw = typeof serial === "string" ? serial.trim() : "";
    const normalized = raw.toUpperCase().replace(/[\s-]+/g, "");

    const domainHash = input.gtin && input.lot ? computeSerialHash(input.gtin, input.lot, raw) : null;
    let maxLegacyCutoff: number;
    try {
      maxLegacyCutoff =
        input.legacyBareHashMaxUnitId !== undefined
          ? assertValidLegacyCutoff(input.legacyBareHashMaxUnitId)
          : getLegacyBareHashMaxUnitId();
    } catch {
      // Security invariant: any invalid or out-of-bounds cutoff rejects bare-hash fallback
      maxLegacyCutoff = -1;
    }

    if (raw.length > 0) {
      const bareMatch =
        ethers.keccak256(ethers.toUtf8Bytes(normalized)) === unit.serialHash ||
        ethers.keccak256(ethers.toUtf8Bytes(raw)) === unit.serialHash;

      if (domainHash !== null && domainHash === unit.serialHash) {
        isSerialValid = true;
      } else if (bareMatch && unitId <= maxLegacyCutoff) {
        isSerialValid = true;
      }
    }

    if (isSerialValid) {
      packagingSerialVerified = true;
    } else {
      // In consumer inspection mode, if serial was omitted (raw is empty), allow inspection of authentic unit
      if (audience === "consumer" && raw.length === 0) {
        packagingSerialVerified = false;
      } else {
        return {
          authentic: false,
          dispensable: false,
          blockReason: "UNIT_NOT_FOUND",
          tierFailed: 1,
          reason: "UNIT_NOT_FOUND",
          message: "Unit details could not be retrieved for the specified identifier or serial.",
          tiers: {
            tier1_registered: false,
            tier2_unsold: false,
            tier3_custodyMatch: false,
            tier4_integrity: false,
            tier5_tamperValid: false,
          },
          diversionDetected: false,
          tamperSealStatus: "unverified",
          packagingSerialVerified: false,
          serialVerified: false,
        };
      }
    }
  } else {
    packagingSerialVerified = true;
  }

  // 2. Tier 2: Double-Dispensing & Replay Check (Status Sold == 2)
  if (unit.status === 2) {
    const isDispensedChild = unit.parentId && String(unit.parentId) !== "0";
    if (isDispensedChild) {
      return {
        authentic: true,
        dispensable: false,
        blockReason: "ALREADY_SOLD_REPLAY",
        tierFailed: null,
        reason: "DISPENSED_PRESCRIPTION",
        message: "Authentic Dispensed Prescription Medication. This individual unit was dispensed to a verified patient under an authorized prescription.",
        tiers: {
          tier1_registered: true,
          tier2_unsold: true,
          tier3_custodyMatch: true,
          tier4_integrity: true,
          tier5_tamperValid: true,
        },
        diversionDetected: false,
        tamperSealStatus: "not_required",
      };
    }

    return {
      authentic: false,
      dispensable: false,
      blockReason: "ALREADY_SOLD_REPLAY",
      tierFailed: 2,
      reason: "ALREADY_SOLD_REPLAY",
      message: `CRITICAL REPLAY WARNING: Unit #${unitId} was ALREADY SOLD and dispensed on-chain. This packaging or QR code sticker has been photocopied or reused. DO NOT DISPENSE!`,
      tiers: {
        tier1_registered: true,
        tier2_unsold: false,
        tier3_custodyMatch: true,
        tier4_integrity: true,
        tier5_tamperValid: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
    };
  }

  // 3. Tier 4: Transit Integrity, Recall, and Expiry Checks
  // 3a. Transit Rejection Check (Status Rejected == 3)
  if (unit.status === 3) {
    return {
      authentic: false,
      dispensable: false,
      blockReason: "REJECTED_QUARANTINE",
      tierFailed: 4,
      reason: "REJECTED_TRANSIT",
      message: `QUARANTINE ALERT: Unit #${unitId} was REJECTED during transit and placed in quarantine isolation. Contact the QA auditor. Dispensing stays blocked until QA clears it on-chain.`,
      tiers: {
        tier1_registered: true,
        tier2_unsold: true,
        tier3_custodyMatch: true,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
    };
  }

  // 3b. Batch Recall Check
  if (unit.isRecalled === true) {
    return {
      authentic: false,
      dispensable: false,
      blockReason: "RECALLED",
      tierFailed: 4,
      reason: "RECALLED",
      message: `RECALL ALERT: Unit #${unitId} belongs to a batch that has been officially recalled by the manufacturer or QA. DO NOT DISPENSE!`,
      tiers: {
        tier1_registered: true,
        tier2_unsold: true,
        tier3_custodyMatch: true,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
    };
  }

  // 3c. Expiry Check
  if (unit.expiry && Number(unit.expiry) > 0 && Math.floor(Date.now() / 1000) > Number(unit.expiry)) {
    const expiryDate = new Date(Number(unit.expiry) * 1000).toISOString().split("T")[0];
    return {
      authentic: false,
      dispensable: false,
      blockReason: "EXPIRED",
      tierFailed: 4,
      reason: "EXPIRED",
      message: `EXPIRY ALERT: Unit #${unitId} expired on ${expiryDate}. This medication has passed its safe shelf life and must not be dispensed.`,
      tiers: {
        tier1_registered: true,
        tier2_unsold: true,
        tier3_custodyMatch: true,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
    };
  }

  // 4. Tier 3: Custody & Diversion Audit
  let isOwnStock = true;
  let diversionDetected = false;
  let message = "Unit verified authentic on-chain.";

  const isPendingTransfer = unit.status === 1;

  if (vendorAddress) {
    const isOwner = unit.currentOwner.toLowerCase() === vendorAddress.toLowerCase();
    const isIncomingPending =
      isPendingTransfer &&
      Boolean(unit.pendingReceiver) &&
      unit.pendingReceiver.toLowerCase() === vendorAddress.toLowerCase();

    if (!isOwner && !isIncomingPending) {
      isOwnStock = false;
      diversionDetected = true;
    }
  }

  if (isPendingTransfer) {
    if (audience === "consumer") {
      message = "CUSTODY NOTICE: This medication is recorded in transit on the blockchain and has not yet been confirmed as received by an authorized pharmacy.";
    } else {
      const isIncomingPending =
        Boolean(vendorAddress) &&
        Boolean(unit.pendingReceiver) &&
        unit.pendingReceiver.toLowerCase() === vendorAddress?.toLowerCase();

      if (isIncomingPending) {
        message = "Unit in transit: Dispatched and awaiting delivery acceptance by this pharmacy.";
      } else {
        message = "Unit in transit: Pending delivery acceptance by the designated recipient. It cannot be dispensed.";
      }
    }
  } else if (!packagingSerialVerified) {
    message = "Unit verified on-chain. Packaging serial unverified: scan packaging barcode or enter serial to verify individual tamper-proof packaging.";
  }

  // 5. Tier 5: Tamper Seal Verification
  let tamperSealStatus: "verified" | "unverified" | "invalid" | "consumed" | "locked" | "unavailable" | "not_provisioned" =
    sealRecord ? "unverified" : "not_provisioned";

  // Check if previously consumed or verified
  if (sealRecord?.consumedAt) {
    tamperSealStatus = "consumed";
  } else if (sealRecord?.state === "VERIFIED") {
    tamperSealStatus = "verified";
  } else if (sealRecord?.state === "LOCKED_REVIEW") {
    tamperSealStatus = "locked";
  } else if (scratchSecret) {
    const cleanSecret = scratchSecret.toLowerCase().trim();
    const expectedLegacyPin = unit.manufacturer.slice(-4).toLowerCase();

    const allowLegacy =
      allowLegacySeals ??
      (typeof process !== "undefined" &&
        process.env?.ALLOW_LEGACY_SEALS === "true" &&
        !isLive);

    if (cleanSecret === expectedLegacyPin) {
      if (allowLegacy) {
        tamperSealStatus = "verified";
      } else {
        // Scheme 0 rejected by default because PIN is derived from public address
        tamperSealStatus = "invalid";
      }
    } else {
      // SEC-P2-002: Arbitrary unauthenticated codes strictly rejected
      tamperSealStatus = "invalid";
    }
  }

  let dispensable = false;
  let blockReason: string | null = null;

  if (isPendingTransfer) {
    dispensable = false;
    blockReason = "IN_TRANSIT_PENDING_ACCEPTANCE";
  } else if (unit.status === 0) {
    if (diversionDetected) {
      dispensable = false;
      blockReason = "CUSTODY_DIVERSION";
    } else if (!packagingSerialVerified) {
      dispensable = false;
      blockReason = "UNVERIFIED_SERIAL";
    } else if (tamperSealStatus === "locked") {
      dispensable = false;
      blockReason = "SEAL_LOCKED";
    } else {
      dispensable = true;
      blockReason = null;
    }
  } else {
    dispensable = false;
    blockReason = "NOT_ACTIVE";
  }

  return {
    authentic: true,
    dispensable,
    blockReason,
    tierFailed: null,
    reason: null,
    message,
    tiers: {
      tier1_registered: true,
      tier2_unsold: unit.status !== 2,
      tier3_custodyMatch: isOwnStock,
      tier4_integrity: unit.status !== 3 && !unit.isRecalled,
      tier5_tamperValid: tamperSealStatus === "verified" || tamperSealStatus === "consumed",
    },
    diversionDetected,
    tamperSealStatus,
    packagingSerialVerified,
    serialVerified: packagingSerialVerified,
  };
}
