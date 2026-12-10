import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import {
  checkRateLimitAsync,
  getClientIp,
  getRateLimitHeaders,
  isValidEthAddress,
  sanitizeInputString,
} from "@/lib/rateLimit";
import { parseGs1DigitalLink, parseGs1ElementString } from "@/lib/gs1";
import { computeSerialHash } from "@/lib/serial";
import { getSealRecord, recordScanAtomic } from "@/lib/db";
import { verifyUnitSeal } from "@/lib/sealVerifier";
import { resolveTenantFromHeadersAsync } from "@/lib/tenantAuth";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import { getReadonlyProvider } from "@/lib/rpc";
import {
  boxStatusV3ToName,
  fetchBoxInfo,
  fetchUnitInfo,
  UnitStatus,
  unitStatusV3ToName,
  type V3BoxInfo,
} from "@/lib/v3/pharmaTreeV3";
import { evaluateTiersV3 } from "@/lib/v3/tierEvaluatorV3";
import {
  getV3RuntimeConfig,
  isProductionDeploymentEnv,
  normalizeHexBytes32,
  parseSafeJsonBody,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

function uniformUnitNotFound(headers: Record<string, string>) {
  return NextResponse.json(
    {
      authentic: false,
      canDispense: false,
      dispensable: false,
      tierFailed: 1,
      reason: "UNIT_NOT_FOUND",
      blockReason: "UNIT_NOT_FOUND",
      message: "Unit details could not be retrieved for the specified identifier or serial.",
    },
    {
      status: 404,
      headers: {
        ...headers,
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    }
  );
}

export async function POST(req: NextRequest) {
  const rl = await checkRateLimitAsync(req, {
    limit: 120,
    windowMs: 60_000,
    prefix: "v3-pos-verify",
    failClosed: isProductionDeploymentEnv(),
  });
  const rateHeaders = getRateLimitHeaders(rl);

  if (rl.redisError) {
    return NextResponse.json(
      {
        authentic: false,
        error: "RATE_LIMIT_SERVICE_UNAVAILABLE",
        message: "Verification service temporarily unavailable. Rate limiter offline.",
      },
      { status: 503, headers: rateHeaders }
    );
  }
  if (!rl.allowed) {
    return NextResponse.json(
      {
        authentic: false,
        error: "RATE_LIMITED",
        message: "Verification query rate limit exceeded. Please retry momentarily.",
      },
      { status: 429, headers: rateHeaders }
    );
  }

  try {
    const tenantResolution = await resolveTenantFromHeadersAsync(req.headers);
    if (tenantResolution.authenticated && tenantResolution.tenant) {
      rateHeaders["X-Tenant-ID"] = tenantResolution.tenant.id;
      rateHeaders["X-Tenant-Tier"] = tenantResolution.tenant.tier;
    }
  } catch {
    // Optional tenant context on verify; proceed with public rate-limited check
  }

  const { chainId, contractAddress } = getV3RuntimeConfig();
  if (!contractAddress || !ethers.isAddress(contractAddress)) {
    return NextResponse.json(
      {
        authentic: false,
        error: "V3_CONTRACT_NOT_CONFIGURED",
        message: "PharmaTreeV3 contract address is not configured.",
      },
      { status: 503, headers: rateHeaders }
    );
  }

  const body = await parseSafeJsonBody(req);
  if (!body) {
    return uniformUnitNotFound(rateHeaders);
  }

  const rawVendor = typeof body.vendorAddress === "string" ? body.vendorAddress.trim() : "";
  const vendorAddress = isValidEthAddress(rawVendor) ? rawVendor.toLowerCase() : undefined;
  const scratchSecret = sanitizeInputString(body.scratchSecret || "", 32);
  const audience = body.audience === "consumer" ? "consumer" : "pos";

  let gtin = typeof body.gtin === "string" ? body.gtin.trim() : undefined;
  let lot = typeof body.lot === "string" ? body.lot.trim() : undefined;
  let serial = typeof body.serial === "string" ? body.serial.trim() : undefined;

  if (typeof body.gs1Payload === "string" && body.gs1Payload.trim()) {
    const parsed =
      parseGs1DigitalLink(body.gs1Payload.trim()) ||
      parseGs1ElementString(body.gs1Payload.trim());
    if (parsed) {
      gtin = gtin ?? parsed.gtin;
      lot = lot ?? parsed.lot;
      serial = serial ?? parsed.serial;
    }
  }

  let unitHash = normalizeHexBytes32(body.unitHash);
  if (!unitHash && gtin && lot && serial) {
    unitHash = computeSerialHash(gtin, lot, serial).toLowerCase();
  }

  if (!unitHash) {
    return uniformUnitNotFound(rateHeaders);
  }

  const ip = getClientIp(req);
  const provider = getReadonlyProvider();

  let unitInfo;
  try {
    unitInfo = await fetchUnitInfo(unitHash, contractAddress, provider);
  } catch (rpcErr) {
    return NextResponse.json(
      {
        authentic: false,
        error: "RPC_FAILOVER_BUSY",
        message: sanitizeErrorMessage(
          rpcErr,
          "Failed to communicate with Ethereum RPC nodes. Please retry scan."
        ),
      },
      { status: 502, headers: rateHeaders }
    );
  }

  if (!unitInfo || unitInfo.batchId <= 0 || unitInfo.status === UnitStatus.None) {
    return uniformUnitNotFound(rateHeaders);
  }

  let boxInfo: V3BoxInfo | null = null;
  if (unitInfo.boxId && unitInfo.boxId !== "0") {
    try {
      boxInfo = await fetchBoxInfo(unitInfo.boxId, contractAddress, provider);
    } catch (rpcErr) {
      return NextResponse.json(
        {
          authentic: false,
          error: "RPC_FAILOVER_BUSY",
          message: sanitizeErrorMessage(
            rpcErr,
            "Failed to communicate with Ethereum RPC nodes while reading boxInfo."
          ),
        },
        { status: 502, headers: rateHeaders }
      );
    }
  }

  let scanRec: any = null;
  try {
    scanRec = await recordScanAtomic(unitHash, ip, "v3_pos_terminal");
  } catch {
    // non-fatal scan telemetry
  }

  let sealRecord: any = null;
  let sealResult: any = null;
  let sealStoreDegraded = false;

  try {
    sealRecord = await getSealRecord(unitHash, contractAddress, chainId);
    if (scratchSecret) {
      sealResult = await verifyUnitSeal({
        unitId: unitHash,
        secret: scratchSecret,
        clientIdentifier: ip,
        chainId,
        contractAddress,
        serialHash: unitHash,
      });
      sealRecord = await getSealRecord(unitHash, contractAddress, chainId);
    }
  } catch (sealErr) {
    console.warn("[v3/pos/verify] Seal store degraded:", sealErr);
    sealStoreDegraded = true;
    sealRecord = null;
    if (scratchSecret) {
      sealResult = {
        valid: false,
        state: "unverified",
        message: "Seal verification store temporarily degraded. On-chain authenticity verified.",
      };
    }
  }

  const evalResult = evaluateTiersV3({
    unitHash,
    gtin,
    lot,
    serial,
    audience,
    vendorAddress,
    unit: {
      batchId: unitInfo.batchId,
      owner: unitInfo.owner,
      boxId: unitInfo.boxId,
      status: unitInfo.status,
      batchRecalled: unitInfo.batchRecalled,
      expiry: unitInfo.expiry,
    },
    box: boxInfo
      ? {
          owner: boxInfo.owner,
          intendedReceiver: boxInfo.intendedReceiver,
          batchId: boxInfo.batchId,
          memberCount: boxInfo.memberCount,
          status: boxInfo.status,
        }
      : null,
    scratchSecret,
    requireVerifiedSeal: Boolean(body.requireVerifiedSeal),
    sealRecord: sealRecord
      ? {
          state: sealRecord.state,
          consumedAt: sealRecord.consumedAt,
          failedAttempts: sealRecord.failedAttempts,
          lockedUntil: sealRecord.lockedUntil,
        }
      : null,
    sealVerification: sealResult,
  });

  if (evalResult.httpStatus === 404 || evalResult.reason === "UNIT_NOT_FOUND") {
    return uniformUnitNotFound(rateHeaders);
  }

  const tamperSealStatus = sealStoreDegraded
    ? "unavailable"
    : sealRecord === null && !sealResult
    ? "not_provisioned"
    : evalResult.tamperSealStatus;

  return NextResponse.json(
    {
      authentic: evalResult.authentic,
      canDispense: evalResult.dispensable,
      dispensable: evalResult.dispensable,
      unitHash: evalResult.unitHash,
      effectiveOwner: evalResult.effectiveOwner,
      boxId: evalResult.boxId,
      boxStatus: evalResult.boxStatus !== null ? boxStatusV3ToName(evalResult.boxStatus).toUpperCase() : null,
      blockReason: evalResult.blockReason,
      tierFailed: evalResult.tierFailed,
      reason: evalResult.reason,
      message: evalResult.message,
      tiers: evalResult.tiers,
      v3Tiers: evalResult.v3Tiers,
      diversionDetected: evalResult.diversionDetected,
      packagingSerialVerified: evalResult.packagingSerialVerified,
      serialVerified: evalResult.serialVerified,
      tamperSealStatus,
      sealProvisioned: sealStoreDegraded ? undefined : sealRecord !== null,
      sealStoreDegraded: sealStoreDegraded ? true : undefined,
      consumedAt: sealRecord?.consumedAt || null,
      unit: {
        unitHash,
        batchId: unitInfo.batchId,
        owner: unitInfo.owner,
        effectiveOwner: evalResult.effectiveOwner,
        boxId: evalResult.boxId,
        status: unitInfo.status,
        statusName: unitStatusV3ToName(unitInfo.status).toUpperCase(),
        batchRecalled: unitInfo.batchRecalled,
        expiry: unitInfo.expiry,
      },
      box: boxInfo
        ? {
            boxId: evalResult.boxId,
            owner: boxInfo.owner,
            intendedReceiver: boxInfo.intendedReceiver,
            status: boxStatusV3ToName(boxInfo.status).toUpperCase(),
            memberCount: boxInfo.memberCount,
            batchId: boxInfo.batchId,
          }
        : null,
      scanRecord: scanRec,
      sealResult: sealResult || undefined,
    },
    {
      status: evalResult.httpStatus,
      headers: { ...rateHeaders, "Cache-Control": "no-store" },
    }
  );
}
