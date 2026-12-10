import { NextRequest } from "next/server";
import { ethers } from "ethers";
import { parseSafePositiveInt } from "@/lib/rateLimit";
import {
  computePayloadHash,
  createOperationOrReplay,
  DurableStoreUnavailable,
  getV3Pool,
} from "@/lib/v3/db";
import {
  DEFAULT_ADMIN_ROLE,
  MANUFACTURER_ROLE,
  QA_ROLE,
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
  safeReconcileV3,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const g = await guardV3Request(req, {
    prefix: "v3-qa-recall-batch",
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
    body.actorAddress || body.qaAddress || body.vendorAddress || forwardRequest?.from;

  const roleCheck = await guardActorRole(ctx, rawActor, [
    QA_ROLE,
    DEFAULT_ADMIN_ROLE,
    MANUFACTURER_ROLE,
  ]);
  if (!roleCheck.ok) return roleCheck.response;
  const actor = roleCheck.actor;

  const idem = extractScopedIdempotencyKey(req, ctx.tenant.id, ctx.rateHeaders);
  if (!idem.ok) return idem.response;

  const batchId = parseSafePositiveInt(body.batchId, 4_294_967_295);
  if (!batchId) {
    return v3NotExecutedResponse(
      "INVALID_BATCH_ID",
      "batchId must be a valid positive uint32 integer.",
      400,
      ctx.rateHeaders
    );
  }

  const rawReason = typeof body.reason === "string" ? body.reason.trim() : "";
  const reasonHash =
    normalizeHexBytes32(body.reasonHash) ||
    (rawReason ? ethers.keccak256(ethers.toUtf8Bytes(rawReason)).toLowerCase() : null);

  if (!reasonHash) {
    return v3NotExecutedResponse(
      "INVALID_REASON",
      "A non-empty reason or non-zero reasonHash is required.",
      400,
      ctx.rateHeaders
    );
  }

  await safeReconcileV3(ctx.chainId, ctx.contractAddress, ctx.provider);

  const payloadHash = computePayloadHash({
    op: "RECALL_BATCH",
    actor,
    batchId,
    reasonHash,
  });

  let reservation;
  try {
    reservation = await createOperationOrReplay(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        opType: "RECALL_BATCH",
        targetId: String(batchId),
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
    opType: "RECALL_BATCH",
    targetId: String(batchId),
    actor,
    method: "recallBatch",
    args: [BigInt(batchId), reasonHash],
    expectedEvent: "BatchRecalled",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    buildResponse: ({ txHash, blockNumber }) => ({
      success: true,
      txHash,
      blockNumber,
      batchId,
      recalled: true,
      reasonHash,
      idempotencyKey: idem.scopedKey,
    }),
  });
}
