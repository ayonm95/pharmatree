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
    prefix: "v3-qa-release-quarantine",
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
      "releaseQuarantine requires between 1 and 100 unit hashes.",
      400,
      ctx.rateHeaders
    );
  }

  const rawEvidence = typeof body.evidence === "string" ? body.evidence.trim() : "";
  const evidenceHash =
    normalizeHexBytes32(body.evidenceHash) ||
    (rawEvidence ? ethers.keccak256(ethers.toUtf8Bytes(rawEvidence)).toLowerCase() : null);

  if (!evidenceHash) {
    return v3NotExecutedResponse(
      "INVALID_EVIDENCE_HASH",
      "A non-empty evidence string or non-zero evidenceHash is required.",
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
    op: "RELEASE_QUARANTINE",
    actor,
    unitHashes: sortedHashes,
    evidenceHash,
  });

  let reservation;
  try {
    reservation = await createOperationOrReplay(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        opType: "RELEASE_QUARANTINE",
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
    opType: "RELEASE_QUARANTINE",
    targetId,
    actor,
    method: "releaseQuarantine",
    args: [unitHashes, evidenceHash],
    expectedEvent: "UnitReleased",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    buildResponse: ({ txHash, blockNumber }) => ({
      success: true,
      txHash,
      blockNumber,
      releasedCount: unitHashes.length,
      unitHashes,
      evidenceHash,
      idempotencyKey: idem.scopedKey,
    }),
  });
}
