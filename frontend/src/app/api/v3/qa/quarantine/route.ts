import crypto from "crypto";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import {
  computePayloadHash,
  createOperationOrReplay,
  DurableStoreUnavailable,
  getV3Pool,
} from "@/lib/v3/db";
import { QA_ROLE } from "@/lib/v3/pharmaTreeV3";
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
    prefix: "v3-qa-quarantine",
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

  const roleCheck = await guardActorRole(ctx, rawActor, [QA_ROLE]);
  if (!roleCheck.ok) return roleCheck.response;
  const actor = roleCheck.actor;

  const idem = extractScopedIdempotencyKey(req, ctx.tenant.id, ctx.rateHeaders);
  if (!idem.ok) return idem.response;

  const rawUnits = Array.isArray(body.unitHashes) ? body.unitHashes : [];
  const unitHashes: string[] = [];
  for (const raw of rawUnits) {
    const h = normalizeHexBytes32(raw);
    if (!h) {
      return v3NotExecutedResponse(
        "INVALID_UNIT_HASH",
        "Every unitHash must be a non-zero 32-byte 0x hex string.",
        400,
        ctx.rateHeaders
      );
    }
    unitHashes.push(h);
  }

  if (unitHashes.length === 0 || unitHashes.length > 100) {
    return v3NotExecutedResponse(
      "INVALID_CHUNK_SIZE",
      "quarantine requires between 1 and 100 unit hashes.",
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

  const sortedHashes = [...unitHashes].sort();
  const targetId =
    sortedHashes.length === 1
      ? sortedHashes[0]
      : crypto.createHash("sha256").update(sortedHashes.join(",")).digest("hex");

  const payloadHash = computePayloadHash({
    op: "QUARANTINE",
    actor,
    unitHashes: sortedHashes,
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
        opType: "QUARANTINE",
        targetId,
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
    opType: "QUARANTINE",
    targetId,
    actor,
    method: "quarantine",
    args: [unitHashes, reasonHash],
    expectedEvent: "UnitQuarantined",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    buildResponse: ({ txHash, blockNumber, events }) => ({
      success: true,
      txHash,
      blockNumber,
      quarantinedCount: unitHashes.length,
      unitHashes,
      reasonHash,
      closedBoxes: events
        .filter((e) => e.eventName === "BoxClosed")
        .map((e) => e.boxId),
      idempotencyKey: idem.scopedKey,
    }),
  });
}
