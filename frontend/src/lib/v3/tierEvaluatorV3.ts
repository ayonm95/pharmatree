import { ethers } from "ethers";
import { computeSerialHash } from "../serial";
import { BoxStatus, UnitStatus } from "./pharmaTreeV3";

export type V3TamperSealStatus =
  | "verified"
  | "unverified"
  | "invalid"
  | "consumed"
  | "locked"
  | "not_required"
  | "unavailable"
  | "not_provisioned";

export interface V3UnitEvaluationInputData {
  batchId: number;
  owner: string;
  boxId: string | bigint | number;
  status: UnitStatus | number;
  batchRecalled: boolean;
  expiry: number | bigint;
  manufacturer?: string;
}

export interface V3BoxEvaluationInputData {
  owner: string;
  intendedReceiver?: string | null;
  batchId?: number;
  memberCount?: number;
  status: BoxStatus | number;
}

export interface EvaluateTiersV3Input {
  unitHash: string;
  gtin?: string;
  lot?: string;
  serial?: string;
  audience?: "pos" | "consumer";
  vendorAddress?: string;
  unit: V3UnitEvaluationInputData | null;
  box?: V3BoxEvaluationInputData | null;
  nowSeconds?: number;
  scratchSecret?: string;
  requireVerifiedSeal?: boolean;
  sealRecord?: {
    state?: string;
    consumedAt?: string | null;
    failedAttempts?: number;
    lockedUntil?: string | null;
  } | null;
  sealVerification?: {
    valid: boolean;
    state: "verified" | "consumed" | "invalid" | "locked";
    message?: string;
    consumedAt?: string | null;
    failedAttempts?: number;
    lockedUntil?: string | null;
  } | null;
}

export interface EvaluateTiersV3Result {
  httpStatus: 200 | 400 | 404;
  unitHash: string;
  effectiveOwner: string;
  boxId: string | null;
  boxStatus: BoxStatus | null;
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
  v3Tiers: {
    tier1_exists: boolean;
    tier2_ownerAndBox: boolean;
    tier3_statusAndExpiry: boolean;
    tier4_tamperSeal: boolean;
    tier5_readyToDispense: boolean;
  };
  diversionDetected: boolean;
  tamperSealStatus: V3TamperSealStatus;
  packagingSerialVerified: boolean;
  serialVerified: boolean;
}

const BYTES32_HEX_RE = /^0x[0-9a-f]{64}$/;

export function normalizeV3UnitHash(unitHash: string): string {
  return String(unitHash ?? "").trim().toLowerCase();
}

export function isValidBytes32Hex(value: string): boolean {
  return BYTES32_HEX_RE.test(normalizeV3UnitHash(value));
}

function uniformNotFoundResult(unitHash: string): EvaluateTiersV3Result {
  return {
    httpStatus: 404,
    unitHash,
    effectiveOwner: ethers.ZeroAddress.toLowerCase(),
    boxId: null,
    boxStatus: null,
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
    v3Tiers: {
      tier1_exists: false,
      tier2_ownerAndBox: false,
      tier3_statusAndExpiry: false,
      tier4_tamperSeal: false,
      tier5_readyToDispense: false,
    },
    diversionDetected: false,
    tamperSealStatus: "unverified",
    packagingSerialVerified: false,
    serialVerified: false,
  };
}

/**
 * Pure 5-Tier Verification Evaluator for PharmaTree v3 (Unit-and-Box).
 *
 * Evaluation order:
 *  Tier 1: Registry & Unit Existence (+ PT1 domain hash check when gtin/lot/serial provided) -> uniform 404 UNIT_NOT_FOUND
 *  Tier 2: Effective Owner & Box State (Loose or Received box only; block Open/Sealed/Shipped/Closed)
 *  Tier 3: Active/Sold/Quarantined & Not Expired & Not Batch Recalled
 *  Tier 4: Scratch Seal Verifier (v2: HMAC behind SEAL_PEPPER with atomic seal_attempts lockout)
 *  Tier 5: Ready to Dispense
 */
export function evaluateTiersV3(input: EvaluateTiersV3Input): EvaluateTiersV3Result {
  const normUnitHash = normalizeV3UnitHash(input.unitHash);
  const audience = input.audience ?? "pos";
  const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);

  // --- Tier 1: Registry & Unit Existence ---
  if (!isValidBytes32Hex(normUnitHash) || normUnitHash === ethers.ZeroHash) {
    return uniformNotFoundResult(normUnitHash);
  }

  const unit = input.unit;
  if (!unit || Number(unit.batchId) <= 0 || Number(unit.status) === UnitStatus.None) {
    return uniformNotFoundResult(normUnitHash);
  }

  if (
    unit.manufacturer !== undefined &&
    (!unit.manufacturer || unit.manufacturer.toLowerCase() === ethers.ZeroAddress)
  ) {
    return uniformNotFoundResult(normUnitHash);
  }

  // Optional PT1 preimage check: if any of gtin/lot/serial is supplied, verify exact PT1 match.
  let packagingSerialVerified = true;
  if (input.gtin !== undefined || input.lot !== undefined || input.serial !== undefined) {
    const gtin = (input.gtin ?? "").trim();
    const lot = (input.lot ?? "").trim();
    const serial = (input.serial ?? "").trim();
    if (gtin && lot && serial) {
      const computed = computeSerialHash(gtin, lot, serial).toLowerCase();
      if (computed !== normUnitHash) {
        return uniformNotFoundResult(normUnitHash);
      }
      packagingSerialVerified = true;
    } else if (audience === "consumer" && !serial) {
      packagingSerialVerified = false;
    } else {
      return uniformNotFoundResult(normUnitHash);
    }
  }

  const normalizedBoxId =
    unit.boxId !== undefined && unit.boxId !== null && BigInt(unit.boxId) !== BigInt(0)
      ? BigInt(unit.boxId).toString()
      : null;

  const boxStatus: BoxStatus | null =
    normalizedBoxId !== null
      ? ((input.box ? Number(input.box.status) : BoxStatus.None) as BoxStatus)
      : null;

  // Effective owner: box owner while boxed, unit owner while loose
  const effectiveOwner = (
    normalizedBoxId !== null && input.box?.owner ? input.box.owner : unit.owner || ethers.ZeroAddress
  ).toLowerCase();

  if (!effectiveOwner || effectiveOwner === ethers.ZeroAddress) {
    return uniformNotFoundResult(normUnitHash);
  }

  // --- Tier 2: Effective Owner & Box State ---
  const isLoose = normalizedBoxId === null;
  const isBoxReceived = normalizedBoxId !== null && boxStatus === BoxStatus.Received;
  const isBoxShipped = normalizedBoxId !== null && boxStatus === BoxStatus.Shipped;
  const boxStateAllowsDispense = isLoose || isBoxReceived;

  const vendorLower = input.vendorAddress ? input.vendorAddress.trim().toLowerCase() : "";
  let custodyMatch = true;
  let diversionDetected = false;

  if (vendorLower) {
    const isOwner = effectiveOwner === vendorLower;
    const isIncomingShipped =
      isBoxShipped &&
      Boolean(input.box?.intendedReceiver) &&
      input.box!.intendedReceiver!.toLowerCase() === vendorLower;

    if (!isOwner && !isIncomingShipped) {
      custodyMatch = false;
      diversionDetected = true;
    }
  }

  const tier2Ok = boxStateAllowsDispense && custodyMatch;

  // --- Tier 3: Active / Sold / Quarantined & Not Expired & Not Batch Recalled ---
  const unitStatus = Number(unit.status) as UnitStatus;

  if (unitStatus === UnitStatus.Sold) {
    return {
      httpStatus: 400,
      unitHash: normUnitHash,
      effectiveOwner,
      boxId: normalizedBoxId,
      boxStatus,
      authentic: false,
      dispensable: false,
      blockReason: "ALREADY_SOLD_REPLAY",
      tierFailed: 3,
      reason: "ALREADY_SOLD_REPLAY",
      message:
        "CRITICAL REPLAY WARNING: This unit was ALREADY SOLD and dispensed on-chain. Do NOT dispense!",
      tiers: {
        tier1_registered: true,
        tier2_unsold: false,
        tier3_custodyMatch: custodyMatch,
        tier4_integrity: true,
        tier5_tamperValid: false,
      },
      v3Tiers: {
        tier1_exists: true,
        tier2_ownerAndBox: tier2Ok,
        tier3_statusAndExpiry: false,
        tier4_tamperSeal: false,
        tier5_readyToDispense: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
      packagingSerialVerified,
      serialVerified: packagingSerialVerified,
    };
  }

  if (unitStatus === UnitStatus.Quarantined) {
    return {
      httpStatus: 400,
      unitHash: normUnitHash,
      effectiveOwner,
      boxId: normalizedBoxId,
      boxStatus,
      authentic: false,
      dispensable: false,
      blockReason: "REJECTED_QUARANTINE",
      tierFailed: 3,
      reason: "REJECTED_TRANSIT",
      message:
        "QUARANTINE ALERT: This unit is quarantined isolation on-chain. Dispensing stays blocked until QA releases it.",
      tiers: {
        tier1_registered: true,
        tier2_unsold: true,
        tier3_custodyMatch: custodyMatch,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      v3Tiers: {
        tier1_exists: true,
        tier2_ownerAndBox: tier2Ok,
        tier3_statusAndExpiry: false,
        tier4_tamperSeal: false,
        tier5_readyToDispense: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
      packagingSerialVerified,
      serialVerified: packagingSerialVerified,
    };
  }

  if (unit.batchRecalled) {
    return {
      httpStatus: 400,
      unitHash: normUnitHash,
      effectiveOwner,
      boxId: normalizedBoxId,
      boxStatus,
      authentic: false,
      dispensable: false,
      blockReason: "RECALLED",
      tierFailed: 3,
      reason: "RECALLED",
      message:
        "RECALL ALERT: This unit belongs to a batch that has been officially recalled. DO NOT DISPENSE!",
      tiers: {
        tier1_registered: true,
        tier2_unsold: true,
        tier3_custodyMatch: custodyMatch,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      v3Tiers: {
        tier1_exists: true,
        tier2_ownerAndBox: tier2Ok,
        tier3_statusAndExpiry: false,
        tier4_tamperSeal: false,
        tier5_readyToDispense: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
      packagingSerialVerified,
      serialVerified: packagingSerialVerified,
    };
  }

  const expirySec = Number(unit.expiry || 0);
  if (expirySec > 0 && nowSec >= expirySec) {
    const expiryDate = new Date(expirySec * 1000).toISOString().split("T")[0];
    return {
      httpStatus: 400,
      unitHash: normUnitHash,
      effectiveOwner,
      boxId: normalizedBoxId,
      boxStatus,
      authentic: false,
      dispensable: false,
      blockReason: "EXPIRED",
      tierFailed: 3,
      reason: "EXPIRED",
      message: `EXPIRY ALERT: Unit expired on ${expiryDate} and must not be dispensed.`,
      tiers: {
        tier1_registered: true,
        tier2_unsold: true,
        tier3_custodyMatch: custodyMatch,
        tier4_integrity: false,
        tier5_tamperValid: false,
      },
      v3Tiers: {
        tier1_exists: true,
        tier2_ownerAndBox: tier2Ok,
        tier3_statusAndExpiry: false,
        tier4_tamperSeal: false,
        tier5_readyToDispense: false,
      },
      diversionDetected: false,
      tamperSealStatus: "unverified",
      packagingSerialVerified,
      serialVerified: packagingSerialVerified,
    };
  }

  // --- Tier 4: Scratch Seal Verifier ---
  let tamperSealStatus: V3TamperSealStatus = input.sealRecord ? "unverified" : "not_provisioned";

  if (input.sealVerification) {
    tamperSealStatus = input.sealVerification.state;
  } else if (input.sealRecord?.consumedAt) {
    tamperSealStatus = "consumed";
  } else if (input.sealRecord?.state === "VERIFIED") {
    tamperSealStatus = "verified";
  } else if (
    input.sealRecord?.state === "LOCKED_REVIEW" ||
    (input.sealRecord?.lockedUntil && Date.now() < new Date(input.sealRecord.lockedUntil).getTime())
  ) {
    tamperSealStatus = "locked";
  } else if (input.scratchSecret && input.scratchSecret.trim().length > 0) {
    // Pure evaluator never accepts raw secrets without verifyUnitSeal() HMAC confirmation
    tamperSealStatus = "invalid";
  }

  const sealValid = tamperSealStatus === "verified" || tamperSealStatus === "consumed";

  // --- Tier 5: Ready to Dispense ---
  let dispensable = false;
  let blockReason: string | null = null;
  let tierFailed: number | null = null;
  let message = "Unit verified authentic on-chain and ready to dispense.";

  if (unitStatus !== UnitStatus.Active) {
    dispensable = false;
    blockReason = "NOT_ACTIVE";
    tierFailed = 3;
    message = "Unit is not in Active status and cannot be dispensed.";
  } else if (!boxStateAllowsDispense) {
    dispensable = false;
    tierFailed = 2;
    if (boxStatus === BoxStatus.Shipped) {
      blockReason = "IN_TRANSIT_PENDING_ACCEPTANCE";
      message =
        audience === "consumer"
          ? "CUSTODY NOTICE: This unit is inside a shipped box that has not yet been received."
          : "Unit is inside a Shipped box awaiting delivery receipt; it cannot be dispensed.";
    } else if (boxStatus === BoxStatus.Closed) {
      blockReason = "BOX_CLOSED";
      message = "Unit is linked to a Closed box and cannot be dispensed.";
    } else {
      blockReason = "BOX_NOT_RECEIVED";
      message = `Unit is inside a ${boxStatus === BoxStatus.Open ? "Open" : boxStatus === BoxStatus.Sealed ? "Sealed" : "non-Received"} box and cannot be dispensed until shipped and received.`;
    }
  } else if (diversionDetected) {
    dispensable = false;
    tierFailed = 2;
    blockReason = "CUSTODY_DIVERSION";
    message = "CUSTODY ALERT: Effective on-chain owner does not match this pharmacy.";
  } else if (!packagingSerialVerified) {
    dispensable = false;
    tierFailed = 1;
    blockReason = "UNVERIFIED_SERIAL";
    message = "Packaging serial unverified: scan unit barcode to verify.";
  } else if (tamperSealStatus === "locked") {
    dispensable = false;
    tierFailed = 4;
    blockReason = "SEAL_LOCKED";
    message = "SECURITY LOCKOUT: Scratch seal verification is locked due to failed attempts.";
  } else if (tamperSealStatus === "invalid") {
    dispensable = false;
    tierFailed = 4;
    blockReason = "SEAL_INVALID";
    message = "Invalid scratch-off tamper seal code.";
  } else if (input.requireVerifiedSeal && !sealValid) {
    dispensable = false;
    tierFailed = 4;
    blockReason = "SEAL_REQUIRED";
    message = "Scratch seal verification is required before dispensing.";
  } else {
    dispensable = true;
    blockReason = null;
    tierFailed = null;
  }

  return {
    httpStatus: 200,
    unitHash: normUnitHash,
    effectiveOwner,
    boxId: normalizedBoxId,
    boxStatus,
    authentic: true,
    dispensable,
    blockReason,
    tierFailed,
    reason: blockReason,
    message,
    tiers: {
      tier1_registered: true,
      tier2_unsold: true,
      tier3_custodyMatch: custodyMatch,
      tier4_integrity: true,
      tier5_tamperValid: sealValid,
    },
    v3Tiers: {
      tier1_exists: true,
      tier2_ownerAndBox: tier2Ok,
      tier3_statusAndExpiry: true,
      tier4_tamperSeal: sealValid,
      tier5_readyToDispense: dispensable,
    },
    diversionDetected,
    tamperSealStatus,
    packagingSerialVerified,
    serialVerified: packagingSerialVerified,
  };
}
