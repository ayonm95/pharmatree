import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { getSealRecord, upsertSealRecord } from "@/lib/db";
import { computeSealVerifier, generateCrockfordSecret } from "@/lib/sealVerifier";
import { computeSerialHash } from "@/lib/serial";
import { consumeResetNonce, isVendorAllowedForTenant } from "@/lib/tenantAuth";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import { DurableStoreUnavailable } from "@/lib/v3/db";
import {
  fetchBatchInfo,
  fetchUnitInfo,
  hasV3Role,
  MANUFACTURER_ROLE,
  UnitStatus,
} from "@/lib/v3/pharmaTreeV3";
import {
  guardV3Request,
  normalizeHexBytes32,
  parseSafeJsonBody,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

const V3_ISSUE_SEAL_TYPES = {
  IssueSeal: [
    { name: "unitHash", type: "bytes32" },
    { name: "nonce", type: "bytes32" },
    { name: "deadline", type: "uint256" },
  ],
};

export async function POST(req: NextRequest) {
  const g = await guardV3Request(req, {
    prefix: "v3-issue-seal",
    ipLimit: 20,
    tenantLimit: 120,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const body = await parseSafeJsonBody(req);
  if (!body) {
    return v3NotExecutedResponse(
      "INVALID_JSON",
      "Request body must be a valid JSON object.",
      400,
      ctx.rateHeaders
    );
  }

  const providedSerial =
    typeof body.serial === "string"
      ? body.serial.trim()
      : typeof body.rawSerial === "string"
      ? body.rawSerial.trim()
      : "";
  const gtin = typeof body.gtin === "string" ? body.gtin.trim() : "";
  const lot = typeof body.lot === "string" ? body.lot.trim() : "";

  let normalizedUnitHash = normalizeHexBytes32(body.unitHash);
  if (!normalizedUnitHash && gtin && lot && providedSerial) {
    normalizedUnitHash = computeSerialHash(gtin, lot, providedSerial).toLowerCase();
  }

  if (!normalizedUnitHash) {
    return v3NotExecutedResponse(
      "INVALID_UNIT_HASH",
      "unitHash must be a valid non-zero 32-byte hex string (0x...) or derivable from gtin, lot, and serial.",
      400,
      ctx.rateHeaders
    );
  }

  if (gtin && lot && providedSerial) {
    const computed = computeSerialHash(gtin, lot, providedSerial).toLowerCase();
    if (computed !== normalizedUnitHash) {
      return v3NotExecutedResponse(
        "PT1_HASH_MISMATCH",
        "Provided unitHash does not match computed PT1 domain hash from GTIN, lot, and serial.",
        400,
        ctx.rateHeaders
      );
    }
  }

  const rawSig = typeof body.signature === "string" ? body.signature.trim() : "";
  const rawNonce = typeof body.nonce === "string" ? body.nonce.trim() : "";
  const numDeadline =
    typeof body.deadline === "number"
      ? body.deadline
      : body.deadline
      ? Number(body.deadline)
      : 0;

  if (!rawSig || !rawNonce || !numDeadline || Number.isNaN(numDeadline)) {
    return v3NotExecutedResponse(
      "INVALID_PARAMETERS",
      "unitHash, EIP-712 signature, nonce, and deadline are required.",
      400,
      ctx.rateHeaders
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec > numDeadline) {
    return v3NotExecutedResponse(
      "EXPIRED_SIGNATURE",
      "Seal issuance signature deadline has expired.",
      401,
      ctx.rateHeaders
    );
  }
  if (numDeadline - nowSec > 10 * 60) {
    return v3NotExecutedResponse(
      "INVALID_DEADLINE",
      "Signature deadline cannot exceed 10 minutes from creation.",
      400,
      ctx.rateHeaders
    );
  }

  const cleanNonce =
    /^0x[0-9a-fA-F]{64}$/.test(rawNonce)
      ? rawNonce.toLowerCase()
      : ethers.keccak256(ethers.toUtf8Bytes(rawNonce)).toLowerCase();

  const effectiveChainId =
    body.chainId !== undefined && body.chainId !== null
      ? Number(body.chainId)
      : ctx.chainId;
  const effectiveContract = (
    typeof body.contractAddress === "string" && body.contractAddress.trim()
      ? body.contractAddress.trim()
      : ctx.contractAddress
  ).toLowerCase();

  if (!ethers.isAddress(effectiveContract)) {
    return v3NotExecutedResponse(
      "INVALID_CONTRACT_ADDRESS",
      "contractAddress must be a valid Ethereum address.",
      400,
      ctx.rateHeaders
    );
  }

  // On-chain unit + batch check
  let unitInfo;
  try {
    unitInfo = await fetchUnitInfo(normalizedUnitHash, effectiveContract, ctx.provider);
  } catch (rpcErr) {
    return v3NotExecutedResponse(
      "RPC_FAILOVER_BUSY",
      sanitizeErrorMessage(rpcErr, "Failed to query PharmaTreeV3 unitInfo."),
      502,
      ctx.rateHeaders
    );
  }

  if (!unitInfo || unitInfo.batchId <= 0 || unitInfo.status === UnitStatus.None) {
    return v3NotExecutedResponse(
      "UNIT_NOT_FOUND",
      "Unit details could not be retrieved for the specified identifier.",
      404,
      ctx.rateHeaders
    );
  }

  if (unitInfo.status === UnitStatus.Sold) {
    return v3NotExecutedResponse(
      "ALREADY_SOLD",
      "Cannot issue seal: unit was already dispensed/sold on-chain.",
      400,
      ctx.rateHeaders
    );
  }
  if (unitInfo.status === UnitStatus.Quarantined) {
    return v3NotExecutedResponse(
      "REJECTED_QUARANTINE",
      "Cannot issue seal: unit is quarantined.",
      400,
      ctx.rateHeaders
    );
  }

  let batchInfo;
  try {
    batchInfo = await fetchBatchInfo(unitInfo.batchId, effectiveContract, ctx.provider);
  } catch (rpcErr) {
    return v3NotExecutedResponse(
      "RPC_FAILOVER_BUSY",
      sanitizeErrorMessage(rpcErr, "Failed to query PharmaTreeV3 batchInfo."),
      502,
      ctx.rateHeaders
    );
  }

  const batchManufacturer = (batchInfo.manufacturer || "").toLowerCase();
  if (!batchManufacturer || batchManufacturer === ethers.ZeroAddress.toLowerCase()) {
    return v3NotExecutedResponse(
      "UNIT_NOT_FOUND",
      "Unit batch manufacturer not found.",
      404,
      ctx.rateHeaders
    );
  }

  // Verify EIP-712("PharmaTreeV3", "3") IssueSeal signature
  const domain = {
    name: "PharmaTreeV3",
    version: "3",
    chainId: BigInt(effectiveChainId),
    verifyingContract: ethers.getAddress(effectiveContract),
  };

  let recovered = "";
  try {
    recovered = ethers
      .verifyTypedData(
        domain,
        V3_ISSUE_SEAL_TYPES,
        {
          unitHash: normalizedUnitHash,
          nonce: cleanNonce,
          deadline: BigInt(numDeadline),
        },
        rawSig
      )
      .toLowerCase();
  } catch {
    return v3NotExecutedResponse(
      "INVALID_SIGNATURE",
      "EIP-712 IssueSeal signature verification failed.",
      400,
      ctx.rateHeaders
    );
  }

  if (!recovered || recovered === ethers.ZeroAddress.toLowerCase()) {
    return v3NotExecutedResponse(
      "INVALID_SIGNATURE",
      "Recovered signer is zero address.",
      400,
      ctx.rateHeaders
    );
  }

  if (recovered !== batchManufacturer) {
    return v3NotExecutedResponse(
      "FORBIDDEN",
      "Only the genesis batch manufacturer can authorize seal issuance.",
      403,
      ctx.rateHeaders
    );
  }

  if (
    body.callerAddress &&
    String(body.callerAddress).trim().toLowerCase() !== recovered
  ) {
    return v3NotExecutedResponse(
      "SIGNER_MISMATCH",
      `Recovered signer (${recovered}) does not match declared callerAddress.`,
      403,
      ctx.rateHeaders
    );
  }

  if (!isVendorAllowedForTenant(ctx.tenant, batchManufacturer)) {
    return v3NotExecutedResponse(
      "UNAUTHORIZED_TENANT_VENDOR",
      "Tenant is not authorized for this unit's manufacturer.",
      403,
      ctx.rateHeaders
    );
  }

  try {
    const hasMfrRole = await hasV3Role(
      MANUFACTURER_ROLE,
      recovered,
      effectiveContract,
      ctx.provider
    );
    if (!hasMfrRole) {
      return v3NotExecutedResponse(
        "UNAUTHORIZED_ROLE",
        "Manufacturer address no longer holds MANUFACTURER_ROLE on-chain.",
        403,
        ctx.rateHeaders
      );
    }
  } catch (rpcErr) {
    return v3NotExecutedResponse(
      "RPC_FAILOVER_BUSY",
      sanitizeErrorMessage(rpcErr, "Failed to verify MANUFACTURER_ROLE."),
      502,
      ctx.rateHeaders
    );
  }

  try {
    const issueNonceKey = ethers
      .keccak256(ethers.toUtf8Bytes(`v3:issue:${cleanNonce}`))
      .toLowerCase();
    const nonceResult = await consumeResetNonce(
      issueNonceKey,
      unitInfo.batchId,
      effectiveChainId,
      effectiveContract
    );
    if (!nonceResult.success) {
      return v3NotExecutedResponse(
        "REPLAYED_SIGNATURE",
        "This seal issuance signature or nonce has already been consumed.",
        409,
        ctx.rateHeaders
      );
    }

    const existing = await getSealRecord(
      normalizedUnitHash,
      effectiveContract,
      effectiveChainId
    );
    if (existing && (existing.state === "active" || existing.state === "SEALED" || existing.state === "VERIFIED")) {
      return v3NotExecutedResponse(
        "ALREADY_ISSUED",
        `Seal already issued for unit ${normalizedUnitHash}.`,
        409,
        ctx.rateHeaders
      );
    }

    const secret = generateCrockfordSecret(12);
    const verifier = computeSealVerifier(normalizedUnitHash, secret, "v2", {
      chainId: effectiveChainId,
      contractAddress: effectiveContract,
      serialHash: normalizedUnitHash,
    });

    await upsertSealRecord(
      {
        unitId: normalizedUnitHash,
        verifier,
        scheme: 2,
        state: "active",
        failedAttempts: 0,
        lockedUntil: null,
        consumedAt: null,
        chainId: effectiveChainId,
        contractAddress: effectiveContract,
        serialHash: normalizedUnitHash,
      },
      { failClosed: true }
    );

    return NextResponse.json(
      {
        success: true,
        unitHash: normalizedUnitHash,
        secret,
      },
      { status: 201, headers: ctx.rateHeaders }
    );
  } catch (err: any) {
    if (err instanceof DurableStoreUnavailable || err?.code === "STORE_UNAVAILABLE") {
      return v3NotExecutedResponse(
        "STORE_UNAVAILABLE",
        err.message || "Durable store unavailable for seal issuance.",
        503,
        ctx.rateHeaders
      );
    }
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        outcome: "not_executed",
        message: sanitizeErrorMessage(err, "Failed to issue v3 tamper seal."),
      },
      { status: 500, headers: ctx.rateHeaders }
    );
  }
}

export async function GET() {
  return NextResponse.json(
    {
      success: false,
      error: "METHOD_NOT_ALLOWED",
      message: "GET not supported on /api/v3/units/issue-seal. Seal issuance is POST-only.",
    },
    { status: 405, headers: { Allow: "POST" } }
  );
}
