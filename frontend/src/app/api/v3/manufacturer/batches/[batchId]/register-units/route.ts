import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { parseSafePositiveInt } from "@/lib/rateLimit";
import { computeSerialHash } from "@/lib/serial";
import { upsertSealRecord } from "@/lib/db";
import { computeSealVerifier, generateCrockfordSecret } from "@/lib/sealVerifier";
import {
  computePayloadHash,
  createOperationOrReplay,
  DurableStoreUnavailable,
  getV3Pool,
  releasePendingOperation,
} from "@/lib/v3/db";
import {
  BatchStatus,
  fetchBatchInfo,
  MANUFACTURER_ROLE,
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

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ batchId: string }> }
) {
  const g = await guardV3Request(req, {
    prefix: "v3-mfr-register-units",
    ipLimit: 30,
    tenantLimit: 120,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const { batchId: rawBatchId } = await context.params;
  const batchId = parseSafePositiveInt(rawBatchId, 4_294_967_295);
  if (!batchId) {
    return v3NotExecutedResponse(
      "INVALID_BATCH_ID",
      "batchId must be a valid positive uint32 integer.",
      400,
      ctx.rateHeaders
    );
  }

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

  const unitHashes: string[] = [];
  if (Array.isArray(body.unitHashes)) {
    for (const raw of body.unitHashes) {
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
  } else if (Array.isArray(body.units)) {
    const defaultGtin = typeof body.gtin === "string" ? body.gtin.trim() : "";
    const defaultLot = typeof body.lot === "string" ? body.lot.trim() : "";
    for (const entry of body.units) {
      if (!entry || typeof entry !== "object") {
        return v3NotExecutedResponse(
          "INVALID_UNIT_ENTRY",
          "Each unit entry must be an object with serial (and gtin/lot).",
          400,
          ctx.rateHeaders
        );
      }
      const gtin = typeof entry.gtin === "string" ? entry.gtin.trim() : defaultGtin;
      const lot = typeof entry.lot === "string" ? entry.lot.trim() : defaultLot;
      const serial = typeof entry.serial === "string" ? entry.serial.trim() : "";
      if (!gtin || !lot || !serial) {
        return v3NotExecutedResponse(
          "INVALID_UNIT_ENTRY",
          "Each unit must supply gtin, lot, and serial.",
          400,
          ctx.rateHeaders
        );
      }
      unitHashes.push(computeSerialHash(gtin, lot, serial).toLowerCase());
    }
  }

  if (unitHashes.length === 0 || unitHashes.length > 100) {
    return v3NotExecutedResponse(
      "INVALID_CHUNK_SIZE",
      "registerUnits requires between 1 and 100 unit hashes per call.",
      400,
      ctx.rateHeaders
    );
  }

  if (new Set(unitHashes).size !== unitHashes.length) {
    return v3NotExecutedResponse(
      "DUPLICATE_UNIT_HASH",
      "Duplicate unitHashes are not permitted in a single registerUnits chunk.",
      400,
      ctx.rateHeaders
    );
  }

  const issueSeals = Boolean(body.issueSeals);
  await safeReconcileV3(ctx.chainId, ctx.contractAddress, ctx.provider);

  const payloadHash = computePayloadHash({
    op: "REGISTER_UNITS",
    actor,
    batchId,
    unitHashes,
    issueSeals,
  });

  const pool = getV3Pool();
  let reservation;
  try {
    reservation = await createOperationOrReplay(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        opType: "REGISTER_UNITS",
        targetId: String(batchId),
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

  const resGate = handleReservationOutcome(reservation, ctx.rateHeaders);
  if (!resGate.acquired) return resGate.response;

  const releaseAndFail = async (error: string, message: string, status: number) => {
    await releasePendingOperation(idem.scopedKey, pool).catch(() => {});
    return v3NotExecutedResponse(error, message, status, ctx.rateHeaders);
  };

  // On-chain batch pre-checks (after reservation so idempotent replays still work)
  let chainBatch;
  try {
    chainBatch = await fetchBatchInfo(batchId, ctx.contractAddress, ctx.provider);
  } catch (rpcErr: any) {
    return releaseAndFail(
      "RPC_FAILOVER_BUSY",
      rpcErr?.message || "Failed to read batchInfo from chain.",
      502
    );
  }

  if (!chainBatch.manufacturer || chainBatch.manufacturer === ethers.ZeroAddress.toLowerCase()) {
    return releaseAndFail(
      "BATCH_NOT_FOUND",
      `Batch #${batchId} does not exist on-chain.`,
      404
    );
  }
  if (chainBatch.manufacturer !== actor) {
    return releaseAndFail(
      "UNAUTHORIZED_MANUFACTURER",
      `Only batch manufacturer (${chainBatch.manufacturer}) can register units for Batch #${batchId}.`,
      403
    );
  }
  if (chainBatch.status !== BatchStatus.Open) {
    return releaseAndFail(
      "BATCH_NOT_OPEN",
      `Batch #${batchId} is closed and cannot register new units.`,
      400
    );
  }
  if (chainBatch.registeredCount + unitHashes.length > chainBatch.declaredCount) {
    return releaseAndFail(
      "EXCEEDS_DECLARED_COUNT",
      `Registering ${unitHashes.length} units would exceed declaredCount (${chainBatch.declaredCount}).`,
      400
    );
  }

  let issuedSeals: Array<{ unitHash: string; secret: string }> | undefined;
  const response = await executeReservedV3Tx({
    ctx,
    scopedKey: idem.scopedKey,
    opType: "REGISTER_UNITS",
    targetId: String(batchId),
    actor,
    method: "registerUnits",
    args: [BigInt(batchId), unitHashes],
    expectedEvent: "UnitsRegistered",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    buildResponse: async ({ txHash, blockNumber }) => {
      if (issueSeals) {
        const seals: Array<{ unitHash: string; secret: string }> = [];
        for (const uh of unitHashes) {
          const secret = generateCrockfordSecret(12);
          const verifier = computeSealVerifier(uh, secret, "v2", {
            chainId: ctx.chainId,
            contractAddress: ctx.contractAddress,
            serialHash: uh,
          });
          await upsertSealRecord(
            {
              unitId: uh,
              verifier,
              scheme: 2,
              state: "active",
              failedAttempts: 0,
              lockedUntil: null,
              consumedAt: null,
              chainId: ctx.chainId,
              contractAddress: ctx.contractAddress,
              serialHash: uh,
            },
            { failClosed: true }
          );
          seals.push({ unitHash: uh, secret });
        }
        issuedSeals = seals;
      }
      // Never persist plaintext secrets inside v3_operations.response_payload
      return {
        success: true,
        txHash,
        blockNumber,
        batchId,
        registeredCount: unitHashes.length,
        unitHashes,
        sealsIssued: issueSeals ? unitHashes.length : 0,
        idempotencyKey: idem.scopedKey,
      };
    },
  });

  // Return one-time plaintext secrets over TLS only when freshly mined (not replay)
  if (issuedSeals && response.status === 200 && !response.headers.get("X-Idempotency-Replay")) {
    const jsonBody = await response.json();
    return NextResponse.json(
      {
        ...jsonBody,
        seals: issuedSeals,
      },
      { status: 200, headers: ctx.rateHeaders }
    );
  }

  return response;
}
