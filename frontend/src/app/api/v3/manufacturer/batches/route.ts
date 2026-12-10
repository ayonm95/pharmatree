import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { formatGtin14 } from "@/lib/gs1";
import { parseSafePositiveInt, sanitizeInputString } from "@/lib/rateLimit";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import {
  computePayloadHash,
  createOperationOrReplay,
  DurableStoreUnavailable,
  getV3Pool,
  listV3Batches,
  normalizeAddress,
} from "@/lib/v3/db";
import { MANUFACTURER_ROLE } from "@/lib/v3/pharmaTreeV3";
import {
  executeReservedV3Tx,
  extractScopedIdempotencyKey,
  guardActorRole,
  guardV3Request,
  handleReservationOutcome,
  normalizeHexBytes32,
  parseSafeJsonBody,
  resolveForwardRequestInput,
  safeReconcileV3,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const g = await guardV3Request(req, {
    prefix: "v3-mfr-batches-get",
    ipLimit: 60,
    tenantLimit: 240,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  try {
    const { searchParams } = new URL(req.url);
    const manufacturerParam = searchParams.get("manufacturer")?.trim() || undefined;
    const limit = Math.min(Math.max(1, Number(searchParams.get("limit") || 50)), 200);
    const offset = Math.max(0, Number(searchParams.get("offset") || 0));

    const batches = await listV3Batches(
      ctx.chainId,
      ctx.contractAddress,
      {
        manufacturer: manufacturerParam ? normalizeAddress(manufacturerParam) : undefined,
        limit,
        offset,
      },
      getV3Pool()
    );

    return NextResponse.json(
      {
        success: true,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        batches,
        total: batches.length,
      },
      { headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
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
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: sanitizeErrorMessage(err, "Failed to list manufacturer batches."),
      },
      { status: 500, headers: ctx.rateHeaders }
    );
  }
}

export async function POST(req: NextRequest) {
  const g = await guardV3Request(req, {
    prefix: "v3-mfr-batches-create",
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
    body.actorAddress ||
    body.manufacturerAddress ||
    body.vendorAddress ||
    forwardRequest?.from;

  const roleCheck = await guardActorRole(ctx, rawActor, [MANUFACTURER_ROLE]);
  if (!roleCheck.ok) return roleCheck.response;
  const actor = roleCheck.actor;

  const idem = extractScopedIdempotencyKey(req, ctx.tenant.id, ctx.rateHeaders);
  if (!idem.ok) return idem.response;

  const rawGtin = typeof body.gtin === "string" ? sanitizeInputString(body.gtin, 32) : "";
  const rawLot = typeof body.lot === "string" ? sanitizeInputString(body.lot, 64) : "";
  const gtinHash =
    normalizeHexBytes32(body.gtinHash) ||
    (rawGtin
      ? ethers.keccak256(
          ethers.toUtf8Bytes(/^\d{1,14}$/.test(rawGtin.replace(/\D/g, "")) ? formatGtin14(rawGtin) : rawGtin)
        ).toLowerCase()
      : null);
  const lotHash =
    normalizeHexBytes32(body.lotHash) ||
    (rawLot ? ethers.keccak256(ethers.toUtf8Bytes(rawLot)).toLowerCase() : null);

  if (!gtinHash || !lotHash) {
    return v3NotExecutedResponse(
      "INVALID_BATCH_IDENTIFIERS",
      "Valid gtin/gtinHash and lot/lotHash are required.",
      400,
      ctx.rateHeaders
    );
  }

  const expiry = parseSafePositiveInt(body.expiry);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!expiry || expiry <= nowSec) {
    return v3NotExecutedResponse(
      "INVALID_EXPIRY",
      "expiry must be a future Unix timestamp in seconds.",
      400,
      ctx.rateHeaders
    );
  }

  const declaredCount = parseSafePositiveInt(body.declaredCount, 1_000_000_000);
  if (!declaredCount) {
    return v3NotExecutedResponse(
      "INVALID_DECLARED_COUNT",
      "declaredCount must be a positive integer.",
      400,
      ctx.rateHeaders
    );
  }

  await safeReconcileV3(ctx.chainId, ctx.contractAddress, ctx.provider);

  const payloadHash = computePayloadHash({
    op: "CREATE_BATCH",
    actor,
    gtinHash,
    lotHash,
    expiry,
    declaredCount,
  });

  let reservation;
  try {
    reservation = await createOperationOrReplay(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        opType: "CREATE_BATCH",
        targetId: `${actor}:${gtinHash}:${lotHash}`,
        payloadHash,
      },
      getV3Pool()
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

  const resGate = handleReservationOutcome(reservation, ctx.rateHeaders);
  if (!resGate.acquired) return resGate.response;

  return executeReservedV3Tx({
    ctx,
    scopedKey: idem.scopedKey,
    opType: "CREATE_BATCH",
    targetId: `${actor}:${gtinHash}:${lotHash}`,
    actor,
    method: "createBatch",
    args: [gtinHash, lotHash, BigInt(expiry), BigInt(declaredCount)],
    expectedEvent: "BatchCreated",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    buildResponse: ({ txHash, blockNumber, primaryEvent }) => ({
      success: true,
      txHash,
      blockNumber,
      batchId: Number(primaryEvent.payload.batchId),
      manufacturer: actor,
      gtinHash,
      lotHash,
      expiry,
      declaredCount,
      idempotencyKey: idem.scopedKey,
    }),
  });
}
