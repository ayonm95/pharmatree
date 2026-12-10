import { NextRequest } from "next/server";
import { ethers } from "ethers";
import { computeSerialHash } from "@/lib/serial";
import {
  checkVendorDailyQuota,
  refundVendorDailyQuota,
} from "@/lib/rateLimit";
import {
  checkTenantDailyQuota,
  getQuotaForTier,
  refundTenantQuota,
} from "@/lib/tenantAuth";
import {
  computePayloadHash,
  DurableStoreUnavailable,
  getV3Pool,
  releasePendingOperation,
  reserveSellUnit,
} from "@/lib/v3/db";
import {
  BoxStatus,
  DISPENSER_ROLE,
  fetchBoxInfo,
  fetchUnitInfo,
  UnitStatus,
} from "@/lib/v3/pharmaTreeV3";
import {
  executeReservedV3Tx,
  extractScopedIdempotencyKey,
  guardActorRole,
  guardV3Request,
  handleReservationOutcome,
  normalizeHexBytes32,
  parseSafeJsonBody,
  resolveForwardRequestInput,
  resolveUnitHashInput,
  safeReconcileV3,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const g = await guardV3Request(req, {
    prefix: "v3-pos-sell",
    ipLimit: 30,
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

  const forwardRequest = resolveForwardRequestInput(body.forwardRequest);
  const rawActor =
    body.vendorAddress || body.actorAddress || forwardRequest?.from;

  const roleCheck = await guardActorRole(ctx, rawActor, [DISPENSER_ROLE]);
  if (!roleCheck.ok) return roleCheck.response;
  const actor = roleCheck.actor;

  const idem = extractScopedIdempotencyKey(req, ctx.tenant.id, ctx.rateHeaders);
  if (!idem.ok) return idem.response;

  const unitHash = resolveUnitHashInput({
    unitHash: body.unitHash,
    gtin: body.gtin,
    lot: body.lot,
    serial: body.serial,
  });

  if (!unitHash) {
    return v3NotExecutedResponse(
      "UNIT_NOT_FOUND",
      "Unit details could not be retrieved for the specified identifier or serial.",
      404,
      ctx.rateHeaders
    );
  }

  // If both unitHash and gtin/lot/serial preimage are supplied, enforce PT1 match
  if (
    normalizeHexBytes32(body.unitHash) &&
    typeof body.gtin === "string" &&
    typeof body.lot === "string" &&
    typeof body.serial === "string" &&
    body.gtin.trim() &&
    body.lot.trim() &&
    body.serial.trim()
  ) {
    const derived = computeSerialHash(body.gtin, body.lot, body.serial).toLowerCase();
    if (derived !== unitHash) {
      return v3NotExecutedResponse(
        "UNIT_NOT_FOUND",
        "Unit details could not be retrieved for the specified identifier or serial.",
        404,
        ctx.rateHeaders
      );
    }
  }

  await safeReconcileV3(ctx.chainId, ctx.contractAddress, ctx.provider);

  const payloadHash = computePayloadHash({
    op: "SELL",
    actor,
    unitHash,
    forwardFrom: forwardRequest?.from?.toLowerCase(),
    forwardNonce: forwardRequest?.nonce?.toString(),
  });

  const pool = getV3Pool();
  let reservation;
  try {
    reservation = await reserveSellUnit(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        unitHash,
        payloadHash,
      },
      pool
    );
  } catch (err: any) {
    if (err instanceof DurableStoreUnavailable || err?.code === "STORE_UNAVAILABLE") {
      return v3NotExecutedResponse(
        "STORE_UNAVAILABLE",
        err.message || "Durable store unavailable.",
        503,
        ctx.rateHeaders
      );
    }
    throw err;
  }

  // Handle REPLAY / IDEMPOTENCY_MISMATCH / IN_FLIGHT_CONFLICT BEFORE mutable chain checks
  const resGate = handleReservationOutcome(
    reservation,
    ctx.rateHeaders,
    "UNIT_SALE_IN_PROGRESS"
  );
  if (!resGate.acquired) return resGate.response;

  const releaseAndFail = async (
    error: string,
    message: string,
    status: number
  ) => {
    await releasePendingOperation(idem.scopedKey, pool).catch(() => {});
    return v3NotExecutedResponse(error, message, status, ctx.rateHeaders);
  };

  // On-chain unit + box state verification
  let unitInfo;
  try {
    unitInfo = await fetchUnitInfo(unitHash, ctx.contractAddress, ctx.provider);
  } catch (rpcErr: any) {
    return releaseAndFail(
      "RPC_FAILOVER_BUSY",
      rpcErr?.message || "Failed to query PharmaTreeV3 unitInfo.",
      502
    );
  }

  if (!unitInfo || unitInfo.batchId <= 0 || unitInfo.status === UnitStatus.None) {
    return releaseAndFail(
      "UNIT_NOT_FOUND",
      "Unit details could not be retrieved for the specified identifier or serial.",
      404
    );
  }

  let effectiveOwner = unitInfo.owner;
  let boxStatus: BoxStatus | null = null;
  if (unitInfo.boxId && unitInfo.boxId !== "0") {
    try {
      const boxInfo = await fetchBoxInfo(unitInfo.boxId, ctx.contractAddress, ctx.provider);
      boxStatus = boxInfo.status;
      if (boxInfo.owner && boxInfo.owner !== ethers.ZeroAddress.toLowerCase()) {
        effectiveOwner = boxInfo.owner;
      }
    } catch (rpcErr: any) {
      return releaseAndFail(
        "RPC_FAILOVER_BUSY",
        rpcErr?.message || "Failed to query PharmaTreeV3 boxInfo.",
        502
      );
    }
  }

  if (effectiveOwner !== actor) {
    return releaseAndFail(
      "CUSTODY_DIVERSION",
      `Effective on-chain owner (${effectiveOwner}) does not match dispenser (${actor}).`,
      403
    );
  }

  if (unitInfo.status === UnitStatus.Sold) {
    return releaseAndFail(
      "ALREADY_SOLD",
      "This unit was already sold and dispensed on-chain.",
      400
    );
  }
  if (unitInfo.status === UnitStatus.Quarantined) {
    return releaseAndFail(
      "REJECTED_QUARANTINE",
      "This unit is quarantined on-chain and cannot be dispensed.",
      400
    );
  }
  if (unitInfo.batchRecalled) {
    return releaseAndFail(
      "RECALLED",
      "This unit belongs to a recalled batch and cannot be dispensed.",
      400
    );
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (unitInfo.expiry > 0 && nowSec >= unitInfo.expiry) {
    return releaseAndFail(
      "EXPIRED",
      "This unit has expired and cannot be dispensed.",
      400
    );
  }
  if (boxStatus !== null && boxStatus !== BoxStatus.Received) {
    const errCode =
      boxStatus === BoxStatus.Shipped
        ? "IN_TRANSIT_PENDING_ACCEPTANCE"
        : "BOX_NOT_RECEIVED";
    return releaseAndFail(
      errCode,
      `Cannot dispense unit inside a non-Received box (boxId=${unitInfo.boxId}, status=${boxStatus}).`,
      400
    );
  }

  // Tenant & Vendor daily quotas (refunded if pre-broadcast fails)
  const effectiveTierLimit = getQuotaForTier(ctx.tenant.tier);
  if (effectiveTierLimit === null) {
    return releaseAndFail(
      "UNKNOWN_TENANT_TIER",
      `Tenant '${ctx.tenant.name}' has unrecognized tier '${ctx.tenant.tier}'.`,
      403
    );
  }

  const tenantDailyLimit =
    ctx.tenant.dailyQuota > 0
      ? Math.min(ctx.tenant.dailyQuota, effectiveTierLimit)
      : effectiveTierLimit;

  let tenantQuota;
  let vendorQuota;
  try {
    tenantQuota = await checkTenantDailyQuota(
      ctx.tenant.id,
      tenantDailyLimit,
      ctx.clientIp
    );
    ctx.rateHeaders["X-Tenant-Quota-Remaining"] = String(tenantQuota.remaining);
    if (!tenantQuota.allowed) {
      return releaseAndFail(
        "TENANT_DAILY_QUOTA_EXCEEDED",
        `Daily transaction quota exceeded for tenant '${ctx.tenant.name}'.`,
        429
      );
    }

    vendorQuota = await checkVendorDailyQuota(actor, 50);
    if (!vendorQuota.allowed) {
      await refundTenantQuota(ctx.tenant.id, ctx.clientIp).catch(() => {});
      return releaseAndFail(
        "VENDOR_DAILY_QUOTA_EXCEEDED",
        `Daily gasless transaction quota exceeded for ${actor} (50 tx/day).`,
        429
      );
    }
  } catch (err: any) {
    await releasePendingOperation(idem.scopedKey, pool).catch(() => {});
    if (err instanceof DurableStoreUnavailable || err?.code === "STORE_UNAVAILABLE") {
      return v3NotExecutedResponse(
        "STORE_UNAVAILABLE",
        err.message || "Durable store unavailable for quota tracking.",
        503,
        ctx.rateHeaders
      );
    }
    throw err;
  }

  return executeReservedV3Tx({
    ctx,
    scopedKey: idem.scopedKey,
    opType: "SELL",
    targetId: unitHash,
    actor,
    method: "sellUnit",
    args: [unitHash],
    expectedEvent: "UnitSold",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    onRollbacked: async () => {
      await refundVendorDailyQuota(actor).catch(() => {});
      await refundTenantQuota(ctx.tenant.id, ctx.clientIp).catch(() => {});
    },
    buildResponse: ({ txHash, blockNumber, events, primaryEvent }) => ({
      success: true,
      relayed: Boolean(forwardRequest || body.useManagedSigner),
      txHash,
      blockNumber,
      unitHash,
      batchId: Number(primaryEvent.payload.batchId),
      soldBy: String(primaryEvent.payload.soldBy || actor),
      fromBoxId:
        primaryEvent.payload.fromBoxId && primaryEvent.payload.fromBoxId !== "0"
          ? String(primaryEvent.payload.fromBoxId)
          : null,
      boxClosed: events.some((e) => e.eventName === "BoxClosed"),
      quotaRemaining: vendorQuota.remaining,
      tenant: {
        id: ctx.tenant.id,
        name: ctx.tenant.name,
        tier: ctx.tenant.tier,
        quotaRemaining: tenantQuota.remaining,
      },
      idempotencyKey: idem.scopedKey,
      timestamp: Math.floor(Date.now() / 1000),
    }),
  });
}
